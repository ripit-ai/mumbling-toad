/** The crawl statistics kept up to date while a crawl runs (storage/stats.ts rebuilds them from the database). */
import { depthKey } from '../storage/stats.js';
import type { CrawlStats, NewPage } from './types.js';

export function emptyStats(): CrawlStats {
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

/** Add a fetched page row to the counts. Robots-blocked rows are not fetched and don't belong here. */
export function countPage(s: CrawlStats, page: NewPage): void {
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
 * The stats as of `now`; `pausedAt` is when the pause in progress began, or 0. A pause in progress counts as
 * paused time, and while paused the clock is shown stopped at this snapshot: with the pause counted up to the
 * same moment, the elapsed time it gives is the one the pause began at, so the UI's own clock cannot run on
 * between snapshots.
 */
export function statsAt(stats: CrawlStats, pausedAt: number, now: number): CrawlStats {
  const activePausedMs = pausedAt > 0 ? now - pausedAt : 0;
  return {
    ...stats,
    pausedDurationMs: stats.pausedDurationMs + activePausedMs,
    ...(pausedAt > 0 && !stats.endTime ? { endTime: now } : {}),
  };
}
