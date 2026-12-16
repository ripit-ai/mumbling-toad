/**
 * Core crawl engine using Crawlee's CheerioCrawler.
 */

import { CheerioCrawler, EnqueueStrategy, Configuration, log } from 'crawlee';
import { createTuiLogger, debugLevelToCrawlee } from './tui-logger.js';
import type {
  CrawlOptions,
  OnPageCrawled,
  OnStatsUpdate,
  OnCrawlComplete,
  OnCrawlError,
  LegacyPageData,
  CrawlStats,
} from './types.js';
import { runExtractors, getContentType } from './extractors/index.js';
import { deriveIndexability } from './indexability.js';
import { normalizeUrl } from '../utils.js';
import type { DebugLevel } from '../debug-logger.js';

export class CrawlEngine {
  private crawler: CheerioCrawler | null = null;
  private statsInterval: NodeJS.Timeout | null = null;
  private pages: LegacyPageData[] = [];
  private isRunning = false;
  private _isPaused = false;
  private pausedAt = 0;
  private stats: CrawlStats = {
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

  constructor(
    private options: CrawlOptions,
    private callbacks: {
      onPageCrawled: OnPageCrawled;
      onStatsUpdate: OnStatsUpdate;
      onCrawlComplete: OnCrawlComplete;
      onCrawlError: OnCrawlError;
      onLogMessage?: (level: string, message: string) => void;
      debugLevel?: DebugLevel;
    }
  ) {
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
    this.crawler?.resume();
  }

  togglePause(): void {
    if (this._isPaused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  async start(url: string): Promise<void> {
    const normalizedUrl = normalizeUrl(url);
    this.stats.startTime = Date.now();
    this.isRunning = true;

    this.crawler = new CheerioCrawler({
      maxConcurrency: this.options.maxConcurrency,
      maxRequestsPerCrawl: this.options.maxPages,
      requestHandlerTimeoutSecs: 30,
      additionalMimeTypes: ['application/xml', 'application/json'],
      // Keep crawl state in memory only; nothing is written to ./storage.
      configuration: new Configuration({ persistStorage: false }),
      // Crawlee v4 verifies TLS by default; an SEO crawler should still report
      // pages on sites with broken certificates, as v3 did.
      ignoreTlsErrors: true,

      preNavigationHooks: [
        async ({ request }) => {
          request.userData.startTime = Date.now();
          
          if (this.options.requestDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, this.options.requestDelayMs));
          }
        },
      ],

      requestHandler: async ({ request, response, $, enqueueLinks }) => {
        const responseTimeMs = Date.now() - (request.userData.startTime as number);
        const statusCode = response?.status || 200;
        const contentType = response?.headers.get('content-type') || 'text/html';

        const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');

        let pageData: LegacyPageData;

        if (isHtml && typeof $ === 'function') {
          const finalUrl = request.loadedUrl || request.url;
          const fields = runExtractors({ $, response: response!, url: request.url, finalUrl });
          const { isIndexable, reasons } = deriveIndexability({
            fields,
            statusCode,
            fetchStatus: statusCode >= 400 ? 'http-error' : 'ok',
            finalUrl,
          });
          const seoData: Partial<LegacyPageData> = {
            title: fields.title,
            h1: fields.h1,
            metaDescription: fields.metaDescription,
            wordCount: fields.wordCount,
            canonical: fields.canonical,
            isIndexable,
            indexabilityReason: reasons[0] ?? null,
            contentType: getContentType(response!),
            statusCode: response!.status || 200,
          };
          pageData = {
            url: request.url,
            finalUrl: request.loadedUrl || request.url,
            statusCode,
            responseTimeMs,
            contentType,
            ...seoData,
          } as LegacyPageData;

          await enqueueLinks({
            strategy: EnqueueStrategy.SameHostname,
          });
        } else {
          pageData = {
            url: request.url,
            finalUrl: request.loadedUrl || request.url,
            statusCode,
            responseTimeMs,
            contentType,
            title: '',
            h1: '',
            metaDescription: '',
            wordCount: 0,
            isIndexable: false,
            indexabilityReason: 'non-HTML content',
            canonical: '',
          };
        }

        this.pages.push(pageData);
        this.stats.pagesCrawled++;
        this.stats.totalResponseTimeMs += responseTimeMs;

        if (pageData.isIndexable) {
          this.stats.indexableCount++;
        } else {
          this.stats.nonIndexableCount++;
        }

        const statusCategory = `${Math.floor(statusCode / 100)}xx`;
        this.stats.statusCodes[statusCategory] = (this.stats.statusCodes[statusCategory] || 0) + 1;

        const mimeType = contentType.split(';')[0]!.trim();
        this.stats.contentTypes[mimeType] = (this.stats.contentTypes[mimeType] || 0) + 1;

        this.callbacks.onPageCrawled(pageData);
      },

      failedRequestHandler: async ({ request }, error) => {
        const errorMessage = error.message;
        const mimeMatch = errorMessage.match(/served Content-Type (\S+),.*only .* are allowed/);

        if (mimeMatch) {
          const contentType = mimeMatch[1]!;
          const mimeType = contentType.split(';')[0]!.trim();
          const pageData: LegacyPageData = {
            url: request.url,
            finalUrl: request.loadedUrl || request.url,
            statusCode: 200,
            responseTimeMs: 0,
            contentType,
            title: '',
            h1: '',
            metaDescription: '',
            wordCount: 0,
            isIndexable: false,
            indexabilityReason: 'non-HTML content',
            canonical: '',
          };

          this.pages.push(pageData);
          this.stats.pagesCrawled++;
          this.stats.nonIndexableCount++;
          this.stats.contentTypes[mimeType] = (this.stats.contentTypes[mimeType] || 0) + 1;
          this.callbacks.onPageCrawled(pageData);
          return;
        }

        this.stats.errors++;
        this.callbacks.onCrawlError(error, request.url);
      },
    });

    this.statsInterval = setInterval(async () => {
      if (this.crawler) {
        const crawlerStats = this.crawler.statistics.state;
        const requestQueue = await this.crawler.getRequestQueue();
        const pending = await requestQueue.getPendingCount();

        this.stats.pagesInQueue = pending;
        this.stats.uniqueUrlsFound = crawlerStats.requestsSucceeded + crawlerStats.requestsFailed + pending;

        const activePausedMs = this.pausedAt > 0 ? Date.now() - this.pausedAt : 0;
        this.callbacks.onStatsUpdate({
          ...this.stats,
          pausedDurationMs: this.stats.pausedDurationMs + activePausedMs,
        });
      }
    }, 500);

    await this.crawler.run([normalizedUrl]);
    await this.stop();
  }

  /**
   * Immediate, synchronous abort for user-initiated shutdown (q / Ctrl+C).
   * Does NOT await Crawlee teardown — the process exits right after.
   */
  abort(): void {
    if (!this.isRunning) return;
    this.isRunning = false;

    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }

    if (this.crawler) {
      this.crawler.teardown().catch(() => {});
      this.crawler = null;
    }
  }

  /**
   * Graceful stop — used when the crawl finishes naturally.
   * Awaits Crawlee teardown so storage is flushed properly.
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;

    if (this._isPaused) {
      this.resume();
    }

    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }

    if (this.crawler) {
      try {
        // run() already tore down the run; destroy() releases what outlives it.
        await this.crawler.destroy();
      } catch (error) {
        if (this.callbacks.onLogMessage) {
          const message = error instanceof Error ? error.message : String(error);
          this.callbacks.onLogMessage('ERROR', `Error during crawler teardown: ${message}`);
        }
      }
      this.crawler = null;
    }

    if (this.pages.length > 0 || this.stats.pagesCrawled > 0) {
      this.callbacks.onCrawlComplete(this.pages, this.stats);
    }
  }
}
