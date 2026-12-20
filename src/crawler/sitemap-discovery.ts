/** Reads the site's XML sitemaps beside a running crawl: stores what they list and queues it. */
import type { Store } from '../storage/store.js';
import { canonicalizeUrl, normalizeUrl } from '../utils.js';
import { fetchCapped, type IHttpClient } from './http-client.js';
import type { SqliteRequestManager } from './request-manager.js';
import { DEFAULT_SITEMAP_LIMITS, discoverSitemaps } from './sitemaps.js';
import type { CrawlOptions } from './types.js';

/** What discovery needs from the crawl it runs beside. */
export interface SitemapDiscovery {
  store: Store;
  sessionId: number;
  startUrl: string;
  options: Pick<CrawlOptions, 'crawlSitemapUrls' | 'maxDepth' | 'userAgent'>;
  queue: Pick<SqliteRequestManager, 'holdOpen' | 'addRequestsBatched'>;
  client: IHttpClient;
  timeoutMs: number;
  /** Aborted when the run ends. */
  signal: AbortSignal;
  isRunning: () => boolean;
  isPaused: () => boolean;
  /** Whether a sitemap file on this URL's host is read: include/exclude patterns are for pages. */
  hostInScope: (url: string) => boolean;
  /** Whether a listed URL is crawled. */
  pageInScope: (url: string) => boolean;
  log: (level: string, message: string) => void;
}

/**
 * Each sitemap and the URLs it lists are recorded, and with Crawl sitemap URLs on (and Max Depth ≥ 1) the
 * in-scope ones are queued as deferred requests at depth 1, behind the link frontier. The queue is held open
 * until discovery ends, so the crawl does not finish first. Returns at once; never fails the crawl.
 */
export function startSitemapDiscovery(crawl: SitemapDiscovery): void {
  const { store, sessionId, options, queue, signal, hostInScope, log } = crawl;
  const release = queue.holdOpen();
  const live = () => crawl.isRunning() && !signal.aborted;
  const crawlUrls = options.crawlSitemapUrls && options.maxDepth >= 1;
  void (async () => {
    try {
      const result = await discoverSitemaps({
        startUrl: normalizeUrl(crawl.startUrl),
        fetch: async (url) => {
          while (crawl.isPaused() && live()) await new Promise((r) => setTimeout(r, 100));
          return fetchCapped(crawl.client, url, {
            allow: hostInScope, userAgent: options.userAgent, maxBytes: DEFAULT_SITEMAP_LIMITS.maxBytes, timeoutMs: crawl.timeoutMs, signal,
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
          const queued = urls.filter((u) => crawl.pageInScope(u));
          if (queued.length === 0) return;
          await queue.addRequestsBatched(queued.map((url) => ({
            url, uniqueKey: canonicalizeUrl(url), crawlDepth: 1, userData: { sitemap: true },
          })));
        },
        signal,
      });
      if (!live()) return;
      store.buffer.enqueue(() => store.sessions.update(sessionId, { sitemapsReadAt: Date.now() }));
      const noun = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
      log('INFO', `Read ${noun(result.sitemaps, 'sitemap')} (${noun(result.urls, 'URL')})`);
    } catch (err) {
      if (live()) log('WARNING', `Could not read the XML sitemaps: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      release();
    }
  })();
}
