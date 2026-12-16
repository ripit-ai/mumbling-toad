/**
 * Core crawl engine using Crawlee's CheerioCrawler, writing every result to a SQLite crawl session.
 *
 * The engine keeps no array of pages: each page becomes one buffered `pages.upsert` op in the store's
 * write buffer, and the crawl frontier lives in the session's `queue` table (SqliteRequestManager).
 */

import { CheerioCrawler, Configuration, log } from 'crawlee';
import { createTuiLogger, debugLevelToCrawlee } from './tui-logger.js';
import type { OnStatsUpdate, OnCrawlComplete, OnCrawlError, CrawlOptions, CrawlStats, NewPage } from './types.js';
import { runExtractors, getContentType } from './extractors/index.js';
import { deriveIndexability } from './indexability.js';
import { SqliteRequestManager } from './request-manager.js';
import { createScope, isInternal, passesPatterns, type Scope } from './scope.js';
import { canonicalizeUrl, normalizeUrl } from '../utils.js';
import { HEARTBEAT_INTERVAL_MS } from '../storage/sessions.js';
import { rebuildStats } from '../storage/stats.js';
import type { Store } from '../storage/store.js';
import type { DebugLevel } from '../debug-logger.js';

export interface EngineCallbacks {
  /** Called after each write-buffer flush that wrote pages, with the session's total page rows. */
  onPagesWritten: (totalPages: number) => void;
  onStatsUpdate: OnStatsUpdate;
  onCrawlComplete: OnCrawlComplete;
  onCrawlError: OnCrawlError;
  onLogMessage?: (level: string, message: string) => void;
  debugLevel?: DebugLevel;
}

/** Test-only tuning of crawlee internals. */
export interface EngineTuning {
  /** Applies to both the navigation and the request handler timeout. Default 30. */
  requestHandlerTimeoutSecs?: number;
  /** Default: crawlee's default. */
  maxRequestRetries?: number;
  /** Default HEARTBEAT_INTERVAL_MS. */
  heartbeatIntervalMs?: number;
}

const STATS_UI_INTERVAL_MS = 500;
const STATS_PERSIST_INTERVAL_MS = 5_000;

function emptyStats(): CrawlStats {
  return {
    pagesCrawled: 0,
    pagesInQueue: 0,
    errors: 0,
    blockedByRobots: 0,
    startTime: 0,
    uniqueUrlsFound: 0,
    indexableCount: 0,
    nonIndexableCount: 0,
    statusCodes: {},
    contentTypes: {},
    totalResponseTimeMs: 0,
    pausedDurationMs: 0,
  };
}

export class CrawlEngine {
  private crawler: CheerioCrawler | null = null;
  private requestManager: SqliteRequestManager | null = null;
  private timers: NodeJS.Timeout[] = [];
  private unsubscribers: Array<() => void> = [];
  private isRunning = false;
  /** Another process took the session over: from then on this engine writes nothing. */
  private lockLost = false;
  private _isPaused = false;
  private pausedAt = 0;
  /** Set when a page op is buffered; the next flush reports onPagesWritten. */
  private pagesDirty = false;
  /** The session's committed page rows: counted once per run, then kept up to date from the buffer. */
  private committedPages = 0;
  /** New page rows inserted by the buffer batch being flushed (not yet committed). */
  private uncommittedPages = 0;
  /** New robots-blocked rows inserted by the buffer batch being flushed (not yet committed). */
  private uncommittedBlocked = 0;
  /** URLs already recorded as robots-blocked in this run: every link to one is skipped again. */
  private readonly blockedThisRun = new Set<string>();
  private stats: CrawlStats = emptyStats();
  private readonly options: CrawlOptions;
  private readonly startUrl: string;
  /** Hosts and include/exclude patterns for this run; Task 4 adds the redirect host here. */
  readonly scope: Scope;

  constructor(
    private readonly store: Store,
    private readonly sessionId: number,
    private readonly callbacks: EngineCallbacks,
    private readonly tuning: EngineTuning = {},
  ) {
    const session = store.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    this.options = session.options;
    this.startUrl = session.startUrl;
    this.scope = createScope(session.startUrl, session.options, session.scopeHost);

    if (this.callbacks.debugLevel) {
      const crawleeLevel = debugLevelToCrawlee(this.callbacks.debugLevel);
      log.setLevel(crawleeLevel);
    } else {
      log.setLevel(log.LEVELS.OFF);
    }

    if (this.callbacks.onLogMessage) {
      const minLevel = this.callbacks.debugLevel ? debugLevelToCrawlee(this.callbacks.debugLevel) : undefined;
      const logger = createTuiLogger(this.callbacks.onLogMessage, minLevel);
      log.setOptions({ logger });
    }
  }

  get isPaused(): boolean {
    return this._isPaused;
  }

  pause(): void {
    if (!this.isRunning || this._isPaused) return;
    this._isPaused = true;
    this.pausedAt = Date.now();
    this.safeFlush();
    this.store.sessions.update(this.sessionId, { status: 'paused' });
    // Resolves once in-flight requests settle; run() stays pending until resume().
    void this.crawler?.pause().catch(() => {});
  }

  resume(): void {
    if (!this._isPaused) return;
    this._isPaused = false;
    if (this.pausedAt > 0) {
      this.stats.pausedDurationMs += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    if (this.isRunning) this.store.sessions.update(this.sessionId, { status: 'running' });
    this.crawler?.resume();
  }

  togglePause(): void {
    if (this._isPaused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  /**
   * Crawl the session. `new` seeds the queue with the start URL; `resume` puts in-progress queue rows
   * back to pending, rebuilds stats from the database, and only fetches up to the remaining max pages.
   * Resolves when the crawl has finished (or has been aborted).
   */
  async start(mode: 'new' | 'resume'): Promise<void> {
    const { store, sessionId } = this;
    store.sessions.acquireLock(sessionId);
    this.isRunning = true;

    try {
      await this.setUp(mode);
    } catch (err) {
      // Leave the session resumable and unlocked rather than half-started.
      this.abort();
      throw err;
    }

    try {
      await this.crawler!.run();
    } catch (err) {
      if (this.isRunning) {
        // A run that ends in an error is not a natural finish: keep the session resumable.
        this.logError('Crawler stopped with an error', err);
        this.callbacks.onCrawlError(err instanceof Error ? err : new Error(String(err)));
        await this.end('stopped');
        return;
      }
    }
    await this.stop();
  }

  /** Everything before `crawler.run()`: queue, stats, session row, buffer listeners, crawler, timers. */
  private async setUp(mode: 'new' | 'resume'): Promise<void> {
    const { store, sessionId } = this;
    const alreadyFetched = mode === 'resume' ? store.pages.countFetched(sessionId) : 0;
    const rm = new SqliteRequestManager(store, sessionId, {
      maxFetches: Math.max(0, this.options.maxPages - alreadyFetched),
    });
    this.requestManager = rm;

    if (mode === 'resume') {
      rm.resetInProgress();
      this.stats = rebuildStats(store, sessionId, await rm.getPendingCount());
      // Elapsed time restarts with this run; paused time from earlier runs no longer applies.
      this.stats.pausedDurationMs = 0;
    } else {
      this.stats = emptyStats();
    }
    this.stats.startTime = Date.now();

    store.sessions.update(sessionId, { status: 'running', endedAt: null });

    this.committedPages = store.pages.count(sessionId);
    this.uncommittedPages = 0;
    this.uncommittedBlocked = 0;
    this.unsubscribers.push(
      store.buffer.onFlush(() => {
        this.committedPages += this.uncommittedPages;
        this.uncommittedPages = 0;
        this.stats.blockedByRobots += this.uncommittedBlocked;
        this.uncommittedBlocked = 0;
        if (!this.pagesDirty) return;
        this.pagesDirty = false;
        this.callbacks.onPagesWritten(this.committedPages);
      }),
      store.buffer.onRollback(() => {
        this.uncommittedPages = 0;
        this.uncommittedBlocked = 0;
        // Rolled-back blocked rows may be recorded again (insertPageIfAbsent keeps that idempotent).
        this.blockedThisRun.clear();
      }),
      store.buffer.onError((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.callbacks.onLogMessage?.('ERROR', `Failed to write crawl data: ${message}`);
        this.callbacks.onCrawlError(err instanceof Error ? err : new Error(message));
      }),
    );
    store.buffer.start();

    if (mode === 'new') {
      const url = normalizeUrl(this.startUrl);
      await rm.addRequest({ url, uniqueKey: canonicalizeUrl(url), crawlDepth: 0 });
    }

    const timeoutSecs = this.tuning.requestHandlerTimeoutSecs ?? 30;
    this.crawler = new CheerioCrawler({
      requestManager: rm,
      maxConcurrency: this.options.maxConcurrency,
      // Max pages is enforced by the request manager's fetch budget, not maxRequestsPerCrawl: crawlee
      // would drop over-budget links before they reach the queue, losing the frontier for a resume.
      requestHandlerTimeoutSecs: timeoutSecs,
      navigationTimeoutSecs: timeoutSecs,
      ...(this.tuning.maxRequestRetries !== undefined ? { maxRequestRetries: this.tuning.maxRequestRetries } : {}),
      additionalMimeTypes: ['application/xml', 'application/json'],
      // Keep crawlee's own state in memory only; nothing is written to ./storage.
      configuration: new Configuration({ persistStorage: false }),
      // Crawlee v4 verifies TLS by default; an SEO crawler should still report
      // pages on sites with broken certificates, as v3 did.
      ignoreTlsErrors: true,
      maxCrawlDepth: this.options.maxDepth,
      respectRobotsTxtFile: this.options.respectRobotsTxt ? { userAgent: this.options.robotsUserAgent } : false,
      onSkippedRequest: ({ request, reason }) => {
        if (reason !== 'robotsTxt') return;
        // A queued request skipped before its fetch (the start URL) gives its fetch-budget slot back.
        if (request.id) this.requestManager?.releaseFetch(request.id);
        this.recordPage(this.blockedByRobotsPage(request.url));
      },

      preNavigationHooks: [
        async ({ request }) => {
          request.headers = { ...request.headers, 'user-agent': this.options.userAgent };
          if (this.options.requestDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, this.options.requestDelayMs));
          }
          // Start the clock after the delay so response times don't include it.
          request.userData.startTime = Date.now();
        },
      ],

      requestHandler: async ({ request, response, $, enqueueLinks }) => {
        const responseTimeMs = Date.now() - (request.userData.startTime as number);
        const statusCode = response?.status || 200;
        const contentType = response?.headers.get('content-type') || 'text/html';
        const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');
        const url = canonicalizeUrl(request.url);
        const finalUrl = canonicalizeUrl(request.loadedUrl || request.url);
        const base = {
          url,
          finalUrl,
          statusCode,
          errorMessage: null,
          responseTimeMs,
          crawlDepth: request.crawlDepth ?? 0,
          redirectUrl: null,
          redirectType: null,
          outlinksCount: null,
          crawledAt: Date.now(),
        };

        let page: NewPage;
        if (isHtml && typeof $ === 'function') {
          const fields = runExtractors({ $, response: response!, url: request.url, finalUrl });
          const fetchStatus = statusCode >= 400 ? 'http-error' : 'ok';
          const { isIndexable, reasons } = deriveIndexability({ fields, statusCode, fetchStatus, finalUrl });
          page = {
            ...base,
            ...fields,
            fetchStatus,
            contentType: getContentType(response!),
            isIndexable,
            indexabilityReasons: reasons,
          };

          await enqueueLinks({
            strategy: 'all',
            transformRequestFunction: (r) => {
              const url = canonicalizeUrl(r.url);
              if (!isInternal(url, this.scope) || !passesPatterns(url, this.scope)) return false;
              return { ...r, uniqueKey: url };
            },
          });
        } else {
          page = this.nonHtmlPage({ ...base, contentType });
        }

        this.recordPage(page);
      },

      failedRequestHandler: async ({ request }, error) => {
        const errorMessage = error.message;
        const url = canonicalizeUrl(request.url);
        const finalUrl = canonicalizeUrl(request.loadedUrl || request.url);
        const base = {
          url,
          finalUrl,
          responseTimeMs: 0,
          crawlDepth: request.crawlDepth ?? 0,
          redirectUrl: null,
          redirectType: null,
          outlinksCount: null,
          crawledAt: Date.now(),
        };
        const mimeMatch = errorMessage.match(/served Content-Type (\S+),.*only .* are allowed/);

        if (mimeMatch) {
          // Non-HTML responses keep this path for now (crawlee rejects their content type).
          this.recordPage(this.nonHtmlPage({ ...base, statusCode: 200, errorMessage: null, contentType: mimeMatch[1]! }));
          return;
        }

        const { reasons } = deriveIndexability({
          fields: { canonical: '', metaRobots: '', xRobotsTag: '' },
          statusCode: null,
          fetchStatus: 'network-error',
          finalUrl,
        });
        this.recordPage({
          ...base,
          statusCode: null,
          fetchStatus: 'network-error',
          errorMessage,
          contentType: '',
          title: '',
          metaDescription: '',
          h1: '',
          wordCount: 0,
          canonical: '',
          metaRobots: '',
          xRobotsTag: '',
          isIndexable: false,
          indexabilityReasons: reasons,
        });
        if (this.isRunning) this.callbacks.onCrawlError(error, request.url);
      },
    });

    this.timers.push(
      setInterval(() => this.emitStats(), STATS_UI_INTERVAL_MS),
      setInterval(() => {
        if (!this.isRunning) return;
        let owned: boolean;
        try {
          owned = store.sessions.heartbeat(sessionId);
        } catch (err) {
          this.logError('Failed to update session heartbeat', err);
          return;
        }
        if (!owned) this.loseLock();
      }, this.tuning.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS),
      setInterval(() => this.persistStats(), STATS_PERSIST_INTERVAL_MS),
    );
  }

  /**
   * Immediate, synchronous abort for user-initiated shutdown (q / Ctrl+C): flush buffered writes, put
   * in-progress queue rows back to pending, mark the session `stopped` and release its lock.
   * Does NOT await Crawlee teardown — the process exits right after.
   */
  abort(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.clearTimers();
    if (this.pausedAt > 0) {
      this.stats.pausedDurationMs += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }

    const { store, sessionId } = this;
    this.safeFlush();
    store.buffer.stop();
    try {
      this.requestManager?.resetInProgress();
      this.refreshQueueStats();
      store.sessions.update(sessionId, {
        status: 'stopped',
        stats: this.stats,
        pausedDurationMs: this.stats.pausedDurationMs,
      });
      store.sessions.releaseLock(sessionId);
    } catch (err) {
      this.logError('Failed to save the stopped session', err);
    }
    this.detach();

    if (this.crawler) {
      this.crawler.teardown().catch(() => {});
      this.crawler = null;
    }
  }

  /**
   * The heartbeat found the session owned by another process. Stop without writing anything (no status,
   * queue or lock change, buffered ops discarded): the session now belongs to the other process.
   */
  private loseLock(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.lockLost = true;
    this.clearTimers();
    this.store.buffer.stop();
    this.store.buffer.discard();
    this.pagesDirty = false;
    this.detach();
    if (this.crawler) {
      this.crawler.teardown().catch(() => {});
      this.crawler = null;
    }
    const err = new Error('lost session lock: another process took this session over');
    this.callbacks.onLogMessage?.('ERROR', err.message);
    this.callbacks.onCrawlError(err);
    this.callbacks.onCrawlComplete(this.currentStats());
  }

  /**
   * Graceful stop — used when the crawl finishes naturally: flush, mark the session `finished` with
   * `endedAt`, release the lock and report completion.
   */
  async stop(): Promise<void> {
    await this.end('finished');
  }

  /**
   * Shared teardown. `finished` (natural completion) sets `endedAt`; `stopped` (the run failed) puts
   * in-progress queue rows back to pending so the session can be resumed. Both release the lock and
   * call onCrawlComplete so the UI leaves the crawling state.
   */
  private async end(outcome: 'finished' | 'stopped'): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;

    if (this._isPaused) {
      this.resume();
    }

    this.clearTimers();

    if (this.crawler) {
      try {
        // run() already tore down the run; destroy() releases what outlives it.
        await this.crawler.destroy();
      } catch (error) {
        this.logError('Error during crawler teardown', error);
      }
      this.crawler = null;
    }

    const { store, sessionId } = this;
    this.safeFlush();
    store.buffer.stop();
    try {
      if (outcome === 'stopped') this.requestManager?.resetInProgress();
      this.refreshQueueStats();
      store.sessions.update(sessionId, {
        status: outcome,
        ...(outcome === 'finished' ? { endedAt: Date.now() } : {}),
        stats: this.stats,
        pausedDurationMs: this.stats.pausedDurationMs,
      });
    } catch (err) {
      this.logError(`Failed to save the ${outcome} session`, err);
    }
    try {
      store.sessions.releaseLock(sessionId);
    } catch (err) {
      this.logError('Failed to release the session lock', err);
    }
    this.detach();

    this.callbacks.onStatsUpdate({ ...this.stats });
    this.callbacks.onCrawlComplete({ ...this.stats });
  }

  // --- internals ----------------------------------------------------------------------------

  private nonHtmlPage(base: Omit<NewPage,
    'fetchStatus' | 'title' | 'metaDescription' | 'h1' | 'wordCount' | 'canonical' | 'metaRobots' |
    'xRobotsTag' | 'isIndexable' | 'indexabilityReasons'>): NewPage {
    const { reasons } = deriveIndexability({
      fields: { canonical: '', metaRobots: '', xRobotsTag: '' },
      statusCode: base.statusCode,
      fetchStatus: 'non-html',
      finalUrl: base.finalUrl,
    });
    return {
      ...base,
      fetchStatus: 'non-html',
      title: '',
      metaDescription: '',
      h1: '',
      wordCount: 0,
      canonical: '',
      metaRobots: '',
      xRobotsTag: '',
      isIndexable: false,
      indexabilityReasons: reasons,
    };
  }

  /** The row of a URL that robots.txt disallowed: never requested, so no status and an unknown depth. */
  private blockedByRobotsPage(rawUrl: string): NewPage {
    const url = canonicalizeUrl(rawUrl);
    return {
      url,
      finalUrl: url,
      statusCode: null,
      fetchStatus: 'blocked-robots',
      errorMessage: null,
      contentType: '',
      responseTimeMs: 0,
      crawlDepth: -1,
      title: '',
      metaDescription: '',
      h1: '',
      wordCount: 0,
      canonical: '',
      metaRobots: '',
      xRobotsTag: '',
      isIndexable: false,
      indexabilityReasons: ['blocked by robots.txt'],
      redirectUrl: null,
      redirectType: null,
      outlinksCount: null,
      crawledAt: Date.now(),
    };
  }

  /** Buffer the page row (one op) and update the live counters. */
  private recordPage(page: NewPage): void {
    if (this.lockLost) return;
    const { store, sessionId } = this;
    if (page.fetchStatus === 'blocked-robots') {
      // Every link to a blocked URL is skipped (crawlee checks robots.txt before the queue dedupes), so
      // record it once, never over an existing row, and count it when the row is actually inserted.
      if (this.blockedThisRun.has(page.url)) return;
      this.blockedThisRun.add(page.url);
      this.pagesDirty = true;
      store.buffer.enqueue(() => {
        if (store.pages.insertPageIfAbsent(sessionId, page)) {
          this.uncommittedPages++;
          this.uncommittedBlocked++;
        }
      });
      return;
    }
    this.pagesDirty = true;
    store.buffer.enqueue(() => {
      if (store.pages.upsertPage(sessionId, page).inserted) this.uncommittedPages++;
    });

    const s = this.stats;
    s.pagesCrawled++;
    if (page.fetchStatus === 'http-error' || page.fetchStatus === 'network-error') s.errors++;
    if (page.isIndexable) s.indexableCount++;
    else s.nonIndexableCount++;
    if (page.fetchStatus !== 'network-error') s.totalResponseTimeMs += page.responseTimeMs;
    if (page.statusCode !== null) {
      const statusCategory = `${Math.floor(page.statusCode / 100)}xx`;
      s.statusCodes[statusCategory] = (s.statusCodes[statusCategory] || 0) + 1;
    }
    if (page.contentType) {
      const mimeType = page.contentType.split(';')[0]!.trim().toLowerCase();
      s.contentTypes[mimeType] = (s.contentTypes[mimeType] || 0) + 1;
    }
  }

  private currentStats(): CrawlStats {
    const activePausedMs = this.pausedAt > 0 ? Date.now() - this.pausedAt : 0;
    return { ...this.stats, pausedDurationMs: this.stats.pausedDurationMs + activePausedMs };
  }

  private emitStats(): void {
    if (!this.isRunning) return;
    try {
      this.refreshQueueStats();
    } catch (err) {
      this.logError('Failed to read queue counts', err);
    }
    if (this.isRunning) this.callbacks.onStatsUpdate(this.currentStats());
  }

  private persistStats(): void {
    if (!this.isRunning) return;
    try {
      const stats = this.currentStats();
      this.store.sessions.update(this.sessionId, { stats, pausedDurationMs: stats.pausedDurationMs });
    } catch (err) {
      this.logError('Failed to save crawl stats', err);
    }
  }

  private refreshQueueStats(): void {
    const rm = this.requestManager;
    if (!rm) return;
    this.stats.pagesInQueue = rm.pendingCount();
    this.stats.uniqueUrlsFound = rm.totalCount();
  }

  private safeFlush(): void {
    try {
      this.store.buffer.flush();
    } catch (err) {
      this.logError('Failed to write crawl data', err);
    }
  }

  private clearTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private detach(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
    this.requestManager?.dispose();
  }

  private logError(context: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.callbacks.onLogMessage?.('ERROR', `${context}: ${message}`);
  }
}
