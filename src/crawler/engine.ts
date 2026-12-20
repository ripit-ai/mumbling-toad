/**
 * Core crawl engine using Crawlee's CheerioCrawler, writing every result to a SQLite crawl session.
 *
 * The engine keeps no array of pages: each page becomes one buffered `pages.upsert` op in the store's
 * write buffer, and the crawl frontier lives in the session's `queue` table (SqliteRequestManager).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CredentialHttpClient } from '../credentials/http-client.js';
import type { Credentials } from '../credentials/resolve.js';
import {
  CheerioCrawler, ConcurrencySystem, Configuration, RequestThrottledError, SessionPool, log, type CheerioCrawlingContext,
} from 'crawlee';
import { Throttle, type ThrottleChange } from './throttle.js';
// The slim build, as crawlee's own parser uses: htmlparser2 only, none of the full build's fetch/encoding deps.
import { load as loadHtml } from 'cheerio/slim';
import { createTuiLogger, debugLevelToCrawlee } from './tui-logger.js';
import {
  NO_AUDIT_FIELDS,
  type OnStatsUpdate, type OnCrawlComplete, type OnCrawlError, type CrawlOptions, type CrawlStats, type NewPage,
  type RedirectType,
  SpellingResult,
} from './types.js';
import type { CheerioAPI } from 'cheerio';
import { runExtractors } from './extractors/index.js';
import { compileRules, type CompiledRules } from './custom-rules.js';
import { runCustomRules } from './custom-extract.js';
import { extractLinks } from './extractors/links.js';
import { extractImages } from './extractors/images.js';
import { deriveIndexability } from './indexability.js';
import { parseDirectives, parseRobotsDirectives } from './robots-directives.js';
import { SqliteRequestManager } from './request-manager.js';
import { DEFAULT_SITEMAP_LIMITS, discoverSitemaps } from './sitemaps.js';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { createScope, isInternal, passesPatterns, redirectFollow, type Scope } from './scope.js';
import { listHosts, seedBatches } from './seeds.js';
import {
  fetchCapped, fetchMetrics, ManualRedirectHttpClient, ORIGINAL_CONTENT_TYPE_HEADER, originalContentType, type IHttpClient,
} from './http-client.js';
import {
  CONTEXT_CLOSE_TIMEOUT_MS,
  DEFAULT_ACCESSIBILITY_TIMEOUT_MS,
  DEFAULT_NAVIGATION_TIMEOUT_MS,
  DEFAULT_POST_LOAD_GRACE_MS,
  RenderError,
  Renderer,
  type RenderResult,
  type RendererLike,
  type RendererOptions,
} from './renderer.js';
import { decideResponse, MAX_RETRY_AFTER_MS } from './handle-response.js';
import { canonicalizeUrl, normalizeUrl, resolveHttpUrl } from '../utils.js';
import { HEARTBEAT_INTERVAL_MS } from '../storage/sessions.js';
import { SpellingChecker } from '../spelling/checker.js';
import { defaultDictionaryFolder } from '../storage/paths.js';
import { depthKey, rebuildStats } from '../storage/stats.js';
import { screenshotFile } from '../storage/paths.js';
import type { Store } from '../storage/store.js';
import type { LinkInput } from '../storage/links.js';
import type { ImageInput, ImageResource } from '../storage/images.js';
import type { DebugLevel } from '../debug-logger.js';
import { runAnalyses, type AnalysisProgress } from '../analysis/index.js';

export interface EngineCallbacks {
  /** Called after each write-buffer flush that wrote pages, with the session's total page rows. */
  onPagesWritten: (totalPages: number) => void;
  onStatsUpdate: OnStatsUpdate;
  onCrawlComplete: OnCrawlComplete;
  onCrawlError: OnCrawlError;
  onLogMessage?: (level: string, message: string) => void;
  /** Progress of the post-crawl analyses run after a natural finish. */
  onAnalysisProgress?: (progress: AnalysisProgress) => void;
  debugLevel?: DebugLevel;
  /** The session's credentials, ready to use: required when its options name any. */
  credentials?: Credentials | null;
}

/** Test-only tuning of crawlee internals. */
export interface EngineTuning {
  /** Applies to both the navigation and the request handler timeout. Default 30. */
  requestHandlerTimeoutSecs?: number;
  /** Default MAX_REQUEST_RETRIES. */
  maxRequestRetries?: number;
  /** Default HEARTBEAT_INTERVAL_MS. */
  heartbeatIntervalMs?: number;
  /** Test seam: the client ManualRedirectHttpClient wraps. Default impit. */
  innerHttpClient?: IHttpClient;
  /** Test seam: launches the renderer when `renderJs` is on. Default `Renderer.launch`. */
  rendererFactory?: (opts: RendererOptions) => Promise<RendererLike>;
  /** Where added spelling dictionaries are. Default `dictionaries` in the program's data folder. */
  dictionaryFolder?: string;
}

const STATS_UI_INTERVAL_MS = 500;
/** Link `rel` values that ask crawlers not to follow the link (sponsored and ugc are nofollow hints). */
const NOFOLLOW_REL = /(?:^|\s)(?:nofollow|sponsored|ugc)(?:\s|$)/i;
const STATS_PERSIST_INTERVAL_MS = 5_000;
/** Retries after the first attempt for 5xx, 429 and network errors. */
const MAX_REQUEST_RETRIES = 2;
/** 429 and 500–599 reach the request handler, which retries them itself (spec 5.7). */
const IGNORED_HTTP_ERROR_STATUS_CODES = [429, ...Array.from({ length: 100 }, (_, i) => 500 + i)];
const REDIRECT_TYPES = new Set(['301', '302', '303', '307', '308']);
/** Session options that keep the crawl's one session (and its cookies) for the whole run. */
const KEEP_SESSION = { maxErrorScore: Infinity, maxUsageCount: Infinity, maxAgeSecs: 10 * 365 * 24 * 3600 };
/** Extra handler time for a render, plus the wait: the renderer's page load, post-load grace and context close. */
const RENDER_BUDGET_SECS = (DEFAULT_NAVIGATION_TIMEOUT_MS + DEFAULT_POST_LOAD_GRACE_MS + CONTEXT_CLOSE_TIMEOUT_MS) / 1000;
const CRASHED_TWICE_MESSAGE = 'Chromium crashed twice; the crawl was stopped';

type Context = CheerioCrawlingContext;
/** What became of a page's render: its result, or why the raw HTML is recorded instead. */
type RenderOutcome = { result: RenderResult } | { failure: string };
/** The row fields every handler path shares. */
type RowBase = Pick<NewPage, 'url' | 'finalUrl' | 'statusCode' | 'errorMessage' | 'responseTimeMs' | 'ttfbMs' | 'htmlBytes' | 'crawlDepth' |
  'redirectUrl' | 'redirectType' | 'outlinksCount' | 'crawledAt' | 'contentType'>;

/** What the HTTP client measured for this response; without it, the time since the request delay ended. */
function responseTimes(request: Context['request'], response: Response): Pick<NewPage, 'responseTimeMs' | 'ttfbMs' | 'htmlBytes'> {
  const metrics = fetchMetrics(response);
  return {
    responseTimeMs: metrics?.totalMs ?? Date.now() - (request.userData.startTime as number),
    ttfbMs: metrics?.ttfbMs ?? null,
    htmlBytes: metrics?.htmlBytes ?? null,
  };
}

/** A URL's host (with port), or '' when it doesn't parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function emptyStats(): CrawlStats {
  return {
    pagesCrawled: 0,
    pagesInQueue: 0,
    errors: 0,
    blockedByRobots: 0,
    startTime: 0,
    endTime: 0,
    uniqueUrlsFound: 0,
    indexableCount: 0,
    nonIndexableCount: 0,
    statusCodes: {},
    contentTypes: {},
    depths: {},
    totalResponseTimeMs: 0,
    pausedDurationMs: 0,
  };
}

/** True for a request queued for an <img> (see queueImages), or the redirect target of one. */
function isImageRequest(request: { userData?: Record<string, unknown> }): boolean {
  return request.userData?.['image'] === true;
}

/** True for an `image/*` content type, ignoring case and parameters. */
export function isImageType(contentType: string): boolean {
  return contentType.split(';')[0]!.trim().toLowerCase().startsWith('image/');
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
  /** Auto throttle state for the current run; null when the option is off. */
  private throttle: Throttle | null = null;
  /** Hosts that answered in this run: only their failures without a response are strain (a dead host isn't). */
  private readonly answeredHosts = new Set<string>();
  private readonly options: CrawlOptions;
  /** The session's custom search and extraction rules; null when it has none. */
  private readonly customRules: CompiledRules | null;
  /** Rules that failed on some page, warned about once each. */
  private readonly failedRules = new Set<string>();
  private readonly startUrl: string;
  /** Aborted when the run ends (stop, abort, lost lock): ends sitemap discovery. */
  private readonly discoveryAbort = new AbortController();
  /** Aborted by pause/stop: cuts short a Retry-After wait in the request handler. */
  private waitAbort = new AbortController();
  /** Headless Chromium for this run, when `renderJs` is on. */
  private renderer: RendererLike | null = null;
  /** The renderer's one close (stop, abort, finish and a second crash may all ask for it). */
  private rendererClosed: Promise<void> | null = null;
  /** Renders in flight, settled once each has been classified (and, when stopping, its request put back). */
  private readonly renders = new Set<Promise<unknown>>();
  /** The teardown in progress, so a later stop() waits for it rather than returning early. */
  private ending: Promise<void> | null = null;
  /** Hosts and include/exclude patterns for this run; a start URL redirect adds its target host here. */
  readonly scope: Scope;
  /**
   * List mode: crawl the session's list (each URL's redirect chain followed wherever it goes) and queue no
   * links; the scope's hosts are the listed hosts (for images); patterns, Max Depth and sitemaps don't apply.
   */
  private readonly listMode: boolean;

  /** Set while the crawl checks spelling. */
  private speller: SpellingChecker | null = null;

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
    this.listMode = session.mode === 'list';
    let rules: CompiledRules | null = null;
    try {
      rules = compileRules(session.options);
    } catch (err) {
      this.callbacks.onLogMessage?.('WARNING', `custom rules ignored: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.customRules = rules && rules.search.length + rules.extraction.length > 0 ? rules : null;
    this.scope = createScope(session.startUrl, session.options, session.scopeHost,
      (message) => this.callbacks.onLogMessage?.('WARNING', message),
      this.listMode ? listHosts(store, sessionId) : []);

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
    this.cancelWaits();
    this.safeFlush();
    this.store.sessions.update(this.sessionId, { status: 'paused' });
    // The queue's hold is what stops dispatching. crawlee's own pause() is a no-op (a logged warning) until
    // its run is dispatching, which with rendering on is only after Chromium has launched; a pause it
    // dropped would leave the crawl running while marked paused, and Retry-After waits (cut short while
    // paused) would refetch a 429 in a tight loop.
    this.requestManager?.hold(true);
    // Resolves once in-flight requests settle; run() stays pending until resume().
    if (this.crawler?.running) void this.crawler.pause().catch(() => {});
  }

  resume(): void {
    if (!this._isPaused) return;
    this._isPaused = false;
    if (this.pausedAt > 0) {
      this.stats.pausedDurationMs += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    if (this.isRunning) this.store.sessions.update(this.sessionId, { status: 'running' });
    this.requestManager?.hold(false);
    if (this.crawler?.running) this.crawler.resume();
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
    // Crawling on without them would record a site of refusals.
    if (this.options.auth && !this.callbacks.credentials) throw new Error('This session needs credentials, which were not loaded');
    store.sessions.acquireLock(sessionId);
    this.isRunning = true;

    try {
      await this.setUp(mode);
    } catch (err) {
      // Leave the session resumable and unlocked rather than half-started.
      this.abort();
      throw err;
    }

    if (this.options.renderJs && !(await this.launchRenderer())) return;

    this.startSitemapDiscovery();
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

  /**
   * Launch the renderer. A launch failure (Chromium missing, no sandbox) is reported and leaves the session
   * `stopped` and unlocked, with the crawler never run. False when the crawl must not run.
   */
  private async launchRenderer(): Promise<boolean> {
    const factory = this.tuning.rendererFactory ?? ((opts: RendererOptions) => Renderer.launch(opts));
    const { userAgent, viewport, blockAssets, renderWaitMs, screenshots, accessibility } = this.options;
    let renderer: RendererLike;
    try {
      renderer = await factory({
        userAgent, viewport, blockAssets, renderWaitMs, screenshots, accessibility, ...(this.callbacks.credentials ? { credentials: this.callbacks.credentials } : {}),
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (!this.isRunning) return false;
      this.callbacks.onLogMessage?.('ERROR', error.message);
      this.callbacks.onCrawlError(new Error(error.message));
      await this.end('stopped');
      return false;
    }
    this.renderer = renderer;
    if (!this.isRunning) {
      // Stopped or aborted while Chromium was starting.
      await this.closeRenderer();
      return false;
    }
    return true;
  }

  /** Null when spelling isn't checked. A failure turns the check off rather than losing every page to it. */
  private checkSpelling($: CheerioAPI, title: string, description: string): SpellingResult | null {
    try {
      return this.speller?.check($, title, description) ?? null;
    } catch (err) {
      this.speller = null;
      this.callbacks.onLogMessage?.('WARNING', `Spelling: the check failed and is off for the rest of this crawl: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The client that sends the crawl's requests; undefined for the default one. */
  private baseClient(): IHttpClient | undefined {
    const { credentials } = this.callbacks;
    return this.tuning.innerHttpClient ?? (credentials ? new CredentialHttpClient(credentials) : undefined);
  }

  /** Close the renderer once; later calls share the first close. */
  private closeRenderer(): Promise<void> {
    if (!this.renderer) return Promise.resolve();
    this.rendererClosed ??= this.renderer.close().catch((err) => this.logError('Failed to close the browser', err));
    return this.rendererClosed;
  }

  /** Everything before `crawler.run()`: queue, stats, session row, buffer listeners, crawler, timers. */
  private async setUp(mode: 'new' | 'resume'): Promise<void> {
    const { store, sessionId } = this;
    for (const line of this.callbacks.credentials?.description ?? []) this.callbacks.onLogMessage?.('INFO', line);
    for (const line of this.callbacks.credentials?.warnings ?? []) this.callbacks.onLogMessage?.('WARNING', line);
    if (this.options.accessibility && !this.options.renderJs) {
      this.callbacks.onLogMessage?.('WARNING', 'Accessibility checks with axe-core need JavaScript rendering: only the HTML checks run');
    }
    if (this.options.spelling) {
      this.speller = new SpellingChecker({
        dictionaryFolder: this.tuning.dictionaryFolder ?? defaultDictionaryFolder(),
        ignore: this.options.spellingIgnore,
        warn: (message) => this.callbacks.onLogMessage?.('WARNING', message),
      });
    }
    const alreadyFetched = mode === 'resume' ? store.pages.countFetched(sessionId) : 0;
    const rm = new SqliteRequestManager(store, sessionId, {
      maxFetches: Math.max(0, this.options.maxPages - alreadyFetched),
    });
    this.requestManager = rm;
    if (this._isPaused) rm.hold(true);

    if (mode === 'resume') {
      rm.resetInProgress();
      this.stats = rebuildStats(store, sessionId, await rm.getPendingCount());
      // Elapsed time restarts with this run; paused time from earlier runs no longer applies.
      this.stats.pausedDurationMs = 0;
    } else {
      this.stats = emptyStats();
    }
    this.stats.startTime = Date.now();
    this.stats.endTime = 0;

    store.sessions.update(sessionId, { status: this._isPaused ? 'paused' : 'running', endedAt: null });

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
      const session = store.sessions.get(this.sessionId)!;
      for (const batch of seedBatches(store, session)) await rm.addRequestsBatched(batch);
      const listed = this.listMode ? store.lists.count(this.sessionId) : 0;
      if (listed > this.options.maxPages) {
        this.callbacks.onLogMessage?.('WARNING',
          `The list has ${listed.toLocaleString('en-US')} URLs but Max Pages is ${this.options.maxPages.toLocaleString('en-US')}: ` +
          'the URLs past it (and their redirects) are not crawled. Raise Max Pages and resume to crawl them.');
      }
    }

    const timeoutSecs = this.tuning.requestHandlerTimeoutSecs ?? 30;
    const renderSecs = this.options.renderJs
      ? RENDER_BUDGET_SECS + (this.options.renderWaitMs + (this.options.accessibility ? DEFAULT_ACCESSIBILITY_TIMEOUT_MS : 0)) / 1000
      : 0;
    this.throttle = this.options.autoThrottle ? new Throttle(this.options.maxConcurrency) : null;
    this.stats.throttle = null;
    this.crawler = new CheerioCrawler({
      requestManager: rm,
      maxConcurrency: this.options.maxConcurrency,
      // Max pages is enforced by the request manager's fetch budget, not maxRequestsPerCrawl: crawlee
      // would drop over-budget links before they reach the queue, losing the frontier for a resume.
      // The handler may sleep out a 429's Retry-After (up to 60 s) before its own work.
      // With rendering, the page's render (load, wait, screenshot) also runs inside the handler.
      requestHandlerTimeoutSecs: timeoutSecs + MAX_RETRY_AFTER_MS / 1000 + renderSecs,
      navigationTimeoutSecs: timeoutSecs,
      maxRequestRetries: this.maxRetries,
      // Redirects are not followed: every hop becomes a row. Non-HTML and error bodies are not downloaded.
      httpClient: new ManualRedirectHttpClient(this.baseClient(), {
        userAgent: this.options.userAgent,
        // robots.txt redirects stay inside the crawl scope, like every other request. A list crawl requests
        // pages on any host its chains reach, so their robots.txt redirects are followed wherever they go.
        allowRedirect: (url) => this.listMode || isInternal(url, this.scope),
      }),
      // One session, so cookies set by a 3xx reach the redirect target. Never add 429 throttling here
      // (sameDomainDelaySecs, a throttling request manager): the handler retries 429s itself.
      // The session is never retired (errors, usage count, age): retiring it would drop its cookie jar.
      sessionPool: new SessionPool({ maxPoolSize: 1, sessionOptions: KEEP_SESSION }),
      // 401/403/429 are rows, not blocked sessions; 429 and 5xx are retried by the handler.
      blockedStatusCodes: [],
      ignoreHttpErrorStatusCodes: IGNORED_HTTP_ERROR_STATUS_CODES,
      // Keep crawlee's own state in memory only; nothing is written to ./storage.
      configuration: new Configuration({ persistStorage: false }),
      // Crawlee v4 verifies TLS by default; an SEO crawler should still report
      // pages on sites with broken certificates, as v3 did.
      ignoreTlsErrors: true,
      // List mode queues no links; its redirect hops are one level deeper each and must not be dropped.
      maxCrawlDepth: this.listMode ? undefined : this.options.maxDepth,
      respectRobotsTxtFile: this.options.respectRobotsTxt ? { userAgent: this.options.robotsUserAgent } : false,
      onSkippedRequest: ({ request, reason }) => {
        if (reason !== 'robotsTxt') return;
        // Only internal URLs are ever queued; anything else is not ours to record or release.
        if (!this.listMode && !isInternal(request.url, this.scope)) return;
        // A queued request skipped before its fetch (the start URL) gives its fetch-budget slot back.
        if (request.id) this.requestManager?.releaseFetch(request.id);
        if (isImageRequest(request)) {
          this.recordImage({ ...this.imageBase(request.url), fetchStatus: 'blocked-robots' });
          return;
        }
        this.recordPage(this.blockedByRobotsPage(request.url));
      },

      preNavigationHooks: [
        async ({ request, extendTimeout }) => {
          // Auto throttle's added delay comes on top of Request Delay. The hooks share the navigation timeout's
          // window, so the wait extends it (and the request's own timeout): it must not time the request out.
          const delayMs = this.options.requestDelayMs + (this.throttle?.state.delayMs ?? 0);
          if (delayMs > 0) {
            extendTimeout(delayMs / 1000);
            await new Promise(resolve => setTimeout(resolve, delayMs));
          }
          // Start the clock after the delay so response times don't include it.
          request.userData.startTime = Date.now();
        },
      ],

      requestHandler: (context) => this.handleResponse(context),

      // Called before each retry. A request that got no response (connection error, timeout) is strain for the
      // auto throttle; the handler reports responses itself (its "retry NNN" errors and cut-short waits are not).
      errorHandler: (context, error) => {
        if (!this.throttle || error instanceof RequestThrottledError || /^retry \d+$/.test(error.message)) return;
        if ((context as { response?: unknown }).response !== undefined || !this.answeredHosts.has(hostOf(context.request.url))) return;
        this.noteThrottle(this.throttle.strain('no response', Date.now()));
      },

      failedRequestHandler: async ({ request }, error) => {
        const errorMessage = error.message;
        if (isImageRequest(request)) {
          this.recordImage({ ...this.imageBase(request.url), fetchStatus: 'network-error', errorMessage });
          if (this.isRunning) this.callbacks.onCrawlError(error, request.url);
          return;
        }
        const url = canonicalizeUrl(request.url);
        const finalUrl = canonicalizeUrl(request.loadedUrl || request.url);
        const base = {
          url,
          finalUrl,
          responseTimeMs: 0,
          ttfbMs: null,
          htmlBytes: null,
          crawlDepth: request.crawlDepth ?? 0,
          redirectUrl: null,
          redirectType: null,
          outlinksCount: null,
          crawledAt: Date.now(),
        };

        const { reasons } = deriveIndexability({
          fields: { canonical: '', metaRobots: '', xRobotsTag: '' },
      robotsToken: this.options.robotsUserAgent,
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
          screenshotPath: null,
          custom: null,
          ...NO_AUDIT_FIELDS,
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
    this.discoveryAbort.abort();
    this.clearTimers();
    this.cancelWaits();
    if (this.pausedAt > 0) {
      this.stats.pausedDurationMs += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.stats.endTime = Date.now();
    this.stats.throttle = null;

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
    void this.closeRenderer();
  }

  /**
   * The heartbeat found the session owned by another process. Stop without writing anything (no status,
   * queue or lock change, buffered ops discarded): the session now belongs to the other process.
   */
  private loseLock(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.lockLost = true;
    this.discoveryAbort.abort();
    this.clearTimers();
    this.cancelWaits();
    this.store.buffer.stop();
    this.store.buffer.discard();
    this.pagesDirty = false;
    this.detach();
    if (this.crawler) {
      this.crawler.teardown().catch(() => {});
      this.crawler = null;
    }
    void this.closeRenderer();
    const err = new Error('lost session lock: another process took this session over');
    // currentStats() adds a pause in progress to pausedDurationMs, so the clock stops where it stood.
    this.stats.endTime = Date.now();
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
  private end(outcome: 'finished' | 'stopped'): Promise<void> {
    if (!this.isRunning) return this.ending ?? Promise.resolve();
    this.ending = this.teardown(outcome);
    return this.ending;
  }

  private async teardown(outcome: 'finished' | 'stopped'): Promise<void> {
    this.isRunning = false;
    this.discoveryAbort.abort();

    if (this._isPaused) {
      this.resume();
    }
    // The run's clock stops here, before the post-crawl analyses.
    this.stats.endTime = Date.now();

    this.clearTimers();
    this.cancelWaits();

    if (this.crawler) {
      try {
        // run() already tore down the run; destroy() releases what outlives it.
        await this.crawler.destroy();
      } catch (error) {
        this.logError('Error during crawler teardown', error);
      }
      this.crawler = null;
    }

    if (this.renderer) {
      // After the crawler stops dispatching: renders cut short by the close put their requests back
      // before the queue is detached.
      await this.closeRenderer();
      await Promise.allSettled([...this.renders]);
    }

    const { store, sessionId } = this;
    // The throttle belongs to the run: the stored and final stats don't show a stale "throttled".
    this.stats.throttle = null;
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
    // Analyses run only after a natural finish, while this process still holds the lock.
    if (outcome === 'finished') await this.analyse();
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

  /**
   * Run the analyses with the heartbeat kept going, so the lock doesn't look stale to other processes
   * however long they take. A heartbeat that finds the session taken over aborts the remaining analyses;
   * their writes re-check the lock anyway and are refused.
   */
  private async analyse(): Promise<void> {
    const { store, sessionId } = this;
    const lost = new AbortController();
    const beat = setInterval(() => {
      try {
        if (!store.sessions.heartbeat(sessionId)) lost.abort();
      } catch (err) {
        this.logError('Failed to update session heartbeat', err);
      }
    }, this.tuning.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);
    try {
      await runAnalyses(store, sessionId, (p) => this.callbacks.onAnalysisProgress?.(p), undefined, lost.signal);
    } catch (err) {
      this.logError('Analysis failed', err);
    } finally {
      clearInterval(beat);
    }
  }

  /** Apply an auto throttle change: the crawler's concurrency limit, the stats, one log line. */
  private noteThrottle(change: ThrottleChange | null): void {
    if (!change) return;
    const { concurrency, delayMs } = change.state;
    // The crawler's own concurrency system is a ConcurrencySystem (typed read-only); its limit can change mid-run.
    const system = this.crawler?.concurrencySystem;
    if (system instanceof ConcurrencySystem) system.maxConcurrency = concurrency;
    this.stats.throttle = change.kind === 'normal' ? null : { concurrency, delayMs };
    const pace = `${concurrency} worker${concurrency === 1 ? '' : 's'}, ${(delayMs / 1000).toFixed(1)} s delay`;
    if (change.kind === 'slower') this.callbacks.onLogMessage?.('WARNING', `Server is struggling (${change.reason}): slowing to ${pace}`);
    else if (change.kind === 'faster') this.callbacks.onLogMessage?.('INFO', `Server recovering: ${pace}`);
    else this.callbacks.onLogMessage?.('INFO', 'Back to full speed');
  }

  /** Effective retries after the first attempt (tests may lower it). */
  private get maxRetries(): number {
    return this.tuning.maxRequestRetries ?? MAX_REQUEST_RETRIES;
  }

  /** The request handler (spec 5.7): one row per response, redirect hops and error responses included. */
  private async handleResponse(context: Context): Promise<void> {
    const { request, response, $ } = context;
    const decision = decideResponse({
      status: response.status,
      headers: response.headers,
      url: request.url,
      retryCount: request.retryCount,
      maxRetries: this.maxRetries,
    });
    if (this.throttle) {
      this.answeredHosts.add(hostOf(request.url));
      const strained = decision.kind === 'retry' && (response.status === 429 || response.status === 503);
      this.noteThrottle(strained ? this.throttle.strain(String(response.status), Date.now()) : this.throttle.success(Date.now()));
    }
    if (decision.kind === 'retry') {
      if (decision.waitMs > 0 && !(await this.wait(decision.waitMs))) {
        // Paused or stopping: put the request back without using a retry; it is fetched again later.
        throw new RequestThrottledError(`wait for ${response.status} cut short`);
      }
      // crawlee retries the request (maxRequestRetries); the last attempt is recorded as an error row.
      throw new Error(`retry ${response.status}`);
    }

    // An image (asked for by an <img>, or answered with an image type) is recorded as an image whatever the
    // response, and never parsed: images are not pages.
    if (isImageRequest(request) || isImageType(originalContentType(response))) {
      await this.handleImageResponse(context, decision);
      return;
    }

    const url = canonicalizeUrl(request.url);
    const base: RowBase = {
      url,
      // Redirects are not followed, so the response is always for the requested URL.
      finalUrl: url,
      statusCode: response.status,
      errorMessage: null,
      ...responseTimes(request, response),
      crawlDepth: request.crawlDepth ?? 0,
      redirectUrl: null,
      redirectType: null,
      outlinksCount: null,
      crawledAt: Date.now(),
      contentType: originalContentType(response),
    };

    switch (decision.kind) {
      case 'redirect': {
        const type = String(decision.status);
        const target = decision.target;
        // Decide (and adopt a scope host) first, so the edge's isInternal reflects the adoption.
        const follow = target ? this.admitRedirect(context, target) : false;
        this.recordPage(this.fieldlessPage({
          ...base,
          redirectUrl: target,
          redirectType: REDIRECT_TYPES.has(type) ? (type as RedirectType) : null,
          errorMessage: decision.error ?? null,
        }, 'redirect'), target ? [this.redirectEdge(target, 'redirect', 0)] : []);
        if (follow) await this.queueRedirect(context, target!);
        return;
      }
      case 'error-row':
        this.recordPage(this.fieldlessPage(base, 'http-error'));
        return;
      case 'non-html':
        // Only a 2xx non-HTML row records its X-Robots-Tag and directives.
        this.recordPage(this.fieldlessPage(base, 'non-html', decision.status >= 200 && decision.status < 300 ? response.headers : undefined));
        return;
      case 'html': {
        let rendered: RenderResult | null = null;
        let renderFailure: string | null = null;
        if (this.renderer) {
          const outcome = await this.renderPage(context);
          if ('result' in outcome) rendered = outcome.result;
          else renderFailure = outcome.failure;
        }
        const page$ = rendered ? loadHtml(rendered.html) : $;
        const ctx = { $: page$, response, url: request.url, finalUrl: url, robotsToken: this.options.robotsUserAgent };
        const { metaRefreshUrl, ...fields } = runExtractors(ctx);
        if (rendered?.accessibility) fields.accessibility = rendered.accessibility;
        if (rendered?.accessibilityError) {
          this.callbacks.onLogMessage?.('WARNING', `accessibility check failed for ${request.url} (HTML checks only): ${rendered.accessibilityError}`);
        }
        if (decision.status < 300) fields.spelling = this.checkSpelling(page$, fields.title, fields.metaDescription);
        const extracted = extractLinks(ctx);
        const images = extractImages(ctx);
        // As every other redirect target: http(s) only, credentials dropped (null when unusable).
        const scriptRedirect = rendered?.clientRedirect ? resolveHttpUrl(rendered.clientRedirect, url) : null;
        // A meta refresh in the DOM wins over a navigation the page's script attempted.
        const redirect: { url: string; type: 'meta-refresh' | 'javascript' } | null = metaRefreshUrl
          ? { url: metaRefreshUrl, type: 'meta-refresh' }
          : scriptRedirect
            ? { url: scriptRedirect, type: 'javascript' }
            : null;
        // A failed render is 'render-error' whatever the status: a 4xx/5xx page whose render failed keeps its
        // real statusCode but is counted as a render error, not an HTTP error (spec: Failures).
        const fetchStatus = renderFailure !== null ? 'render-error' : decision.status >= 400 ? 'http-error' : 'ok';
        const { isIndexable, reasons } = deriveIndexability({
          fields, statusCode: decision.status, fetchStatus, finalUrl: url, robotsToken: this.options.robotsUserAgent,
        });
        const follow = redirect ? this.admitRedirect(context, redirect.url) : false;
        const edges: LinkInput[] = extracted.map(({ url: toUrl, ...l }) => ({ ...l, toUrl, isInternal: isInternal(toUrl, this.scope) }));
        const { canonicalHeader } = fields;
        if (canonicalHeader && !edges.some((e) => e.type === 'canonical' && e.toUrl === canonicalHeader)) {
          edges.push({
            toUrl: canonicalHeader, type: 'canonical', anchor: '', rel: 'canonical', nofollow: false,
            isInternal: isInternal(canonicalHeader, this.scope), position: edges.length,
          });
        }
        // Hreflang alternates are edges too (code as anchor, html/header as rel): the analysis joins on them.
        for (const h of fields.hreflang ?? []) {
          edges.push({ toUrl: h.url, type: 'hreflang', anchor: h.code, rel: h.source, nofollow: false, isInternal: isInternal(h.url, this.scope), position: edges.length });
        }
        if (redirect) {
          edges.push(this.redirectEdge(redirect.url, redirect.type === 'javascript' ? 'javascript-redirect' : 'meta-refresh', edges.length));
        }
        const hyperlinks = extracted.filter((l) => l.type === 'hyperlink');
        if (renderFailure !== null) {
          this.callbacks.onLogMessage?.('WARNING', `render failed for ${request.url}: ${renderFailure}`);
        }
        const screenshotPath = rendered ? await this.saveScreenshot(url, rendered) : null;
        // Stopped while the screenshot was written: record nothing (see renderPage).
        if (!this.isRunning) await this.putBackStopped(request, 'stopped while saving the screenshot');
        this.recordPage({
          ...base,
          ...NO_AUDIT_FIELDS,
          ...fields,
          ...(redirect ? { redirectUrl: redirect.url, redirectType: redirect.type } : {}),
          ...(renderFailure !== null ? { errorMessage: `render failed: ${renderFailure}` } : {}),
          outlinksCount: hyperlinks.length,
          fetchStatus,
          isIndexable,
          indexabilityReasons: reasons,
          screenshotPath,
          custom: this.customRules
            ? runCustomRules(this.customRules, page$, rendered ? rendered.html : String(context.body ?? ''), (name, err) => {
              if (this.failedRules.has(name)) return;
              this.failedRules.add(name);
              this.callbacks.onLogMessage?.('WARNING', `custom rule "${name}" failed on ${url}: ${err instanceof Error ? err.message : String(err)}`);
            })
            : null,
        }, edges, images);
        if (follow) await this.queueRedirect(context, redirect!.url);
        await this.queueImages(request, images);
        // Only internal, pattern-passing URLs reach crawlee, which checks robots.txt before the transform:
        // an external host is never contacted, not even for its robots.txt. With Respect meta robots on, a
        // nofollow page queues none of its links and a nofollow/sponsored/ugc link is not queued (both are
        // still recorded as edges above); redirects, meta refreshes and script redirects are followed anyway.
        // Canonical targets (HTML and Link header) are queued whatever Respect meta robots says.
        // Hreflang alternates are queued the same way: their checks need them crawled.
        const canonicalTargets = edges.filter((e) => (e.type === 'canonical' || e.type === 'hreflang') && e.toUrl !== url).map((e) => e.toUrl);
        const urls = this.listMode ? [] : [...new Set(
          [...this.followableLinks(hyperlinks, fields, request).map((l) => l.url), ...canonicalTargets].filter((u) => this.inScope(u)),
        )];
        if (urls.length > 0) {
          await context.addRequests(urls, {
            transformRequestFunction: (r) => ({ ...r, uniqueKey: canonicalizeUrl(r.url) }),
          });
        }
        return;
      }
    }
  }

  /**
   * Render the fetched page. A page error is retried (thrown) until the last attempt, whose raw HTML is then
   * recorded as a render error. A crash or our own close puts the request back without using a retry;
   * a second crash stops the crawl. A render that completes after the engine stopped (e.g. as stop()
   * closes the browser) is treated like one cut short by the close: nothing is recorded after teardown,
   * and the request is crawled again on resume.
   */
  private async renderPage(context: Context): Promise<RenderOutcome> {
    const { request, response } = context;
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      if (name !== ORIGINAL_CONTENT_TYPE_HEADER) headers[name] = value;
    });
    const attempt = this.renderer!.render({ url: request.url, status: response.status, headers, body: String(context.body) })
      .then(
        (result): RenderOutcome | Promise<RenderOutcome> =>
          this.isRunning ? { result } : this.renderFailed(context, new RenderError('closed', 'renderer closed')),
        (err: unknown) => this.renderFailed(context, err),
      );
    this.renders.add(attempt);
    try {
      return await attempt;
    } finally {
      this.renders.delete(attempt);
    }
  }

  /** Classify a failed render: the outcome to record, or the error to throw (see renderPage). */
  private async renderFailed(context: Context, err: unknown): Promise<RenderOutcome> {
    const { request } = context;
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof RenderError && err.kind !== 'page') {
      if (!this.isRunning) await this.putBackStopped(request, `render cut short (${err.kind}): ${message}`);
      if (this.renderer && this.renderer.crashes >= 2) {
        this.callbacks.onLogMessage?.('ERROR', CRASHED_TWICE_MESSAGE);
        this.callbacks.onCrawlError(new Error(CRASHED_TWICE_MESSAGE));
        void this.end('stopped');
      }
      throw new RequestThrottledError(`render cut short (${err.kind}): ${message}`);
    }
    if (request.retryCount < this.maxRetries) throw err;
    return { failure: message };
  }

  /**
   * The engine stopped while this request was in flight: put it back (before the queue is detached, if it
   * still is attached) and throw, so nothing is recorded and crawlee doesn't mark it handled. A request
   * the detached queue no longer takes stays `in-progress` and is reset to pending on resume.
   */
  private async putBackStopped(request: Context['request'], reason: string): Promise<never> {
    await this.requestManager?.reclaimRequest(request);
    throw new RequestThrottledError(reason);
  }

  /** Write a render's screenshot next to the database; its db-relative path, or null (with a warning). */
  private async saveScreenshot(url: string, rendered: RenderResult): Promise<string | null> {
    if (rendered.screenshotError !== null) {
      this.callbacks.onLogMessage?.('WARNING', `screenshot failed for ${url}: ${rendered.screenshotError}`);
      return null;
    }
    if (!rendered.screenshot) return null;
    const file = screenshotFile(this.store.path, this.sessionId, url);
    try {
      await mkdir(dirname(file.absolute), { recursive: true });
      await writeFile(file.absolute, rendered.screenshot);
      return file.relative;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.callbacks.onLogMessage?.('WARNING', `could not save the screenshot of ${url}: ${message}`);
      return null;
    }
  }

  /**
   * Read the site's XML sitemaps beside the crawl (Read XML sitemaps on, and not already read for this
   * session): each sitemap and the URLs it lists are recorded, and with Crawl sitemap URLs on (and Max Depth
   * ≥ 1) the in-scope ones are queued as deferred requests at depth 1, behind the link frontier. The queue
   * is held open until discovery ends, so the crawl does not finish first. Never fails the crawl.
   */
  private startSitemapDiscovery(): void {
    const { store, sessionId, options } = this;
    if (this.listMode || !options.readSitemaps || store.sessions.get(sessionId)?.sitemapsReadAt || !this.requestManager) return;
    const rm = this.requestManager;
    const release = rm.holdOpen();
    const signal = this.discoveryAbort.signal;
    const client = this.baseClient() ?? new ImpitHttpClient();
    const timeoutMs = (this.tuning.requestHandlerTimeoutSecs ?? 30) * 1000;
    // Sitemap files only need the scope's hosts: include/exclude patterns are for pages.
    const hostInScope = (url: string) => isInternal(url, this.scope);
    const live = () => this.isRunning && !signal.aborted;
    const crawlUrls = options.crawlSitemapUrls && options.maxDepth >= 1;
    void (async () => {
      try {
        const result = await discoverSitemaps({
          startUrl: normalizeUrl(this.startUrl),
          fetch: async (url) => {
            while (this._isPaused && live()) await new Promise((r) => setTimeout(r, 100));
            return fetchCapped(client, url, {
              allow: hostInScope, userAgent: options.userAgent, maxBytes: DEFAULT_SITEMAP_LIMITS.maxBytes, timeoutMs, signal,
            });
          },
          inScope: hostInScope,
          onSitemap: (r) => {
            if (live()) store.buffer.enqueue(() => store.sitemaps.upsert(sessionId, r));
          },
          onUrls: async (sitemapUrl, urls) => {
            if (!live()) return;
            store.buffer.enqueue(() => store.sitemaps.addUrls(sessionId, sitemapUrl, urls));
            if (!crawlUrls) return;
            const queued = urls.filter((u) => this.inScope(u));
            if (queued.length === 0) return;
            await rm.addRequestsBatched(queued.map((url) => ({
              url, uniqueKey: canonicalizeUrl(url), crawlDepth: 1, userData: { sitemap: true },
            })));
          },
          signal,
        });
        if (!live()) return;
        store.buffer.enqueue(() => store.sessions.update(sessionId, { sitemapsReadAt: Date.now() }));
        const noun = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
        this.callbacks.onLogMessage?.('INFO', `Read ${noun(result.sitemaps, 'sitemap')} (${noun(result.urls, 'URL')})`);
      } catch (err) {
        if (live()) this.callbacks.onLogMessage?.('WARNING', `Could not read the XML sitemaps: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        release();
      }
    })();
  }

  private inScope(url: string): boolean {
    if (this.listMode) return isInternal(url, this.scope);
    return isInternal(url, this.scope) && passesPatterns(url, this.scope);
  }

  /**
   * Whether a redirect or meta refresh target is fetched: only in-scope targets are (see redirectFollow).
   * Other targets stay on the row (and its edge) only; the crawl never moves to another host.
   */
  private admitRedirect(context: Context, target: string): boolean {
    // A listed URL's chain is followed to its end, whatever the host or the patterns.
    if (context.request.userData.listChain === true) return true;
    const startChain = context.request.userData.startChain === true;
    return redirectFollow(target, this.scope, { startChain }) === 'follow';
  }

  /** The one edge of a redirect or meta refresh row, to its target. */
  private redirectEdge(target: string, type: 'redirect' | 'meta-refresh' | 'javascript-redirect', position: number): LinkInput {
    return { toUrl: target, type, anchor: '', rel: '', nofollow: false, isInternal: isInternal(target, this.scope), position };
  }

  /**
   * Queue an admitted redirect target, one level deeper (crawlee applies depth and robots.txt). An image's
   * redirect target is asked for as an image too.
   */
  private async queueRedirect(context: Context, target: string, image = false): Promise<void> {
    const { request } = context;
    const startChain = request.userData.startChain === true;
    const listChain = request.userData.listChain === true;
    await context.addRequests([{
      url: target,
      uniqueKey: target,
      userData: {
        redirectedFrom: request.url,
        ...(startChain ? { startChain: true } : {}),
        ...(listChain ? { listChain: true } : {}),
        ...(image ? { image: true } : {}),
      },
    }], {
      // A list chain is finished before the next listed URL: Max Pages then cuts whole URLs off the end of
      // the list, never the redirect targets of URLs already crawled.
      forefront: listChain,
    });
  }

  /**
   * Queue a page's in-scope images, to be fetched as images (status, type and size; never parsed). Added to
   * the queue directly, at the page's own depth, so Max Depth never strands a page's images; crawlee still
   * checks robots.txt before each fetch. The request manager serves them outside the Max Pages budget.
   * Images are not links, so the nofollow rules don't apply. External images are never requested.
   */
  private async queueImages(request: Context['request'], images: readonly ImageInput[]): Promise<void> {
    const urls = [...new Set(images.map((i) => i.url))].filter((u) => this.inScope(u));
    if (urls.length === 0 || !this.requestManager || !this.isRunning) return;
    await this.requestManager.addRequestsBatched(urls.map((url) => ({
      url,
      uniqueKey: canonicalizeUrl(url),
      crawlDepth: request.crawlDepth ?? 0,
      userData: { image: true },
    })));
  }

  /** Record the response to an image request (or an image-typed response): redirect target followed, nothing parsed. */
  private async handleImageResponse(context: Context, decision: ReturnType<typeof decideResponse>): Promise<void> {
    const { request, response } = context;
    const base = this.imageBase(request.url);
    const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
    const fetched: ImageResource = {
      ...base,
      statusCode: response.status,
      contentType: originalContentType(response),
      sizeBytes: Number.isFinite(declared) && declared >= 0 ? declared : null,
      responseTimeMs: responseTimes(request, response).responseTimeMs,
      fetchStatus: response.status >= 400 ? 'http-error' : 'non-html',
    };
    if (decision.kind === 'redirect') {
      const target = decision.target;
      const follow = target ? this.admitRedirect(context, target) : false;
      this.recordImage({ ...fetched, fetchStatus: 'redirect', redirectUrl: target, errorMessage: decision.error ?? null });
      if (follow) await this.queueRedirect(context, target!, true);
      return;
    }
    this.recordImage(fetched);
  }

  /** An image row's fields before its response is known. */
  private imageBase(rawUrl: string): ImageResource {
    return {
      url: canonicalizeUrl(rawUrl),
      statusCode: null,
      fetchStatus: 'network-error',
      errorMessage: null,
      contentType: '',
      sizeBytes: null,
      responseTimeMs: 0,
      redirectUrl: null,
      crawledAt: Date.now(),
    };
  }

  /** Buffer an image row. Images are not pages: no page row, no page stats; the views still refresh. */
  private recordImage(image: ImageResource): void {
    if (this.lockLost) return;
    const { store, sessionId } = this;
    this.pagesDirty = true;
    store.buffer.enqueue(() => {
      store.images.upsertResource(sessionId, image);
    });
  }

  /** Sleep `ms`; false when pause/stop cut it short. */
  private wait(ms: number): Promise<boolean> {
    const { signal } = this.waitAbort;
    // A response that arrives after pause/stop does not start a wait either.
    if (signal.aborted || this._isPaused || !this.isRunning) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** End every running Retry-After wait; later waits run normally again. */
  private cancelWaits(): void {
    this.waitAbort.abort();
    this.waitAbort = new AbortController();
  }

  /** The hyperlinks to queue: all of them, unless Respect meta robots rules some or all out. */
  private followableLinks<L extends { rel: string }>(
    hyperlinks: L[],
    fields: { metaRobots: string; xRobotsTag: string },
    request: Context['request'],
  ): L[] {
    if (!this.options.respectMetaRobots) return hyperlinks;
    if (parseRobotsDirectives(fields.metaRobots, fields.xRobotsTag, this.options.robotsUserAgent).nofollow) {
      if (request.userData.startChain === true) {
        this.callbacks.onLogMessage?.(
          'WARNING',
          `The start page ${request.url} has a nofollow robots directive, so its links are not followed ` +
            '(turn off Respect meta robots in Options to crawl them).',
        );
      }
      return [];
    }
    return hyperlinks.filter((l) => !NOFOLLOW_REL.test(l.rel));
  }

  /**
   * A row with no extracted fields: redirects, error responses not parsed, non-HTML. `headers`, given for
   * 2xx non-HTML rows only, supplies the X-Robots-Tag and its directives; other rows get none.
   */
  private fieldlessPage(base: RowBase, fetchStatus: 'redirect' | 'http-error' | 'non-html', headers?: Headers): NewPage {
    const token = this.options.robotsUserAgent;
    const xRobotsTag = headers ? (headers.get('x-robots-tag') || '').toLowerCase() : '';
    const { reasons } = deriveIndexability({
      fields: { canonical: '', metaRobots: '', xRobotsTag },
      robotsToken: token,
      statusCode: base.statusCode,
      fetchStatus,
      finalUrl: base.finalUrl,
    });
    return {
      ...base,
      fetchStatus,
      title: '',
      metaDescription: '',
      h1: '',
      wordCount: 0,
      canonical: '',
      metaRobots: '',
      xRobotsTag,
      isIndexable: reasons.length === 0,
      indexabilityReasons: reasons,
      screenshotPath: null,
      custom: null,
      ...NO_AUDIT_FIELDS,
      ...(headers ? { directives: parseDirectives({ metaRobots: '', xRobotsTag, token }) } : {}),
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
      ttfbMs: null,
      htmlBytes: null,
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
      screenshotPath: null,
      custom: null,
      redirectUrl: null,
      redirectType: null,
      outlinksCount: null,
      crawledAt: Date.now(),
      ...NO_AUDIT_FIELDS,
    };
  }

  /**
   * Buffer the page row (one op) and update the live counters. A fetched row's outgoing edges are
   * replaced in the same op (none given = none kept), so row and edges commit or roll back together.
   */
  private recordPage(page: NewPage, links: readonly LinkInput[] = [], images: readonly ImageInput[] = []): void {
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
      const { inserted } = store.pages.upsertPage(sessionId, page);
      store.links.replaceFrom(sessionId, page.url, links);
      store.images.replaceForPage(sessionId, page.url, images);
      if (inserted) this.uncommittedPages++;
    });

    const s = this.stats;
    s.pagesCrawled++;
    if (page.fetchStatus === 'http-error' || page.fetchStatus === 'network-error' || page.fetchStatus === 'render-error') s.errors++;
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
    const depth = depthKey(page.crawlDepth);
    s.depths = { ...s.depths, [depth]: (s.depths?.[depth] ?? 0) + 1 };
  }

  /**
   * The stats as of now. A pause in progress counts as paused time, and while paused the clock is shown
   * stopped at this snapshot: with the pause counted up to the same moment, the elapsed time it gives is
   * the one the pause began at, so the UI's own clock cannot run on between snapshots.
   */
  private currentStats(): CrawlStats {
    const now = Date.now();
    const activePausedMs = this.pausedAt > 0 ? now - this.pausedAt : 0;
    return {
      ...this.stats,
      pausedDurationMs: this.stats.pausedDurationMs + activePausedMs,
      ...(this.pausedAt > 0 && !this.stats.endTime ? { endTime: now } : {}),
    };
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
      // Saved with the clock stopped at this save: if the process dies, the stored session's elapsed time
      // ends here rather than running on.
      const current = this.currentStats();
      const stats = { ...current, endTime: current.endTime || Date.now() };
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
