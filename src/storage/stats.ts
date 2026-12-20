import type { CrawlStats } from '../crawler/types.js';
import type { Store } from './store.js';

/** Depths past this are counted together. */
const MAX_LISTED_DEPTH = 10;

/** The key of `CrawlStats.depths` a page at `depth` counts under. */
export function depthKey(depth: number): string {
    return depth > MAX_LISTED_DEPTH ? `${MAX_LISTED_DEPTH + 1}+` : String(depth);
}

/** Rebuild crawl statistics from the persisted page rows using grouped SQL queries. */
export function rebuildStats(store: Store, sessionId: number, pendingInQueue: number): CrawlStats {
    const { db } = store;
    const session = store.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);

    const pagesCrawled = store.pages.countFetched(sessionId);

    const totals = db
        .prepare(
            `SELECT
                COALESCE(SUM(fetch_status IN ('http-error', 'network-error', 'render-error')), 0) AS errors,
                COALESCE(SUM(fetch_status = 'blocked-robots'), 0) AS blocked,
                COALESCE(SUM(fetch_status != 'blocked-robots' AND is_indexable = 1), 0) AS indexable,
                COALESCE(SUM(fetch_status != 'blocked-robots' AND COALESCE(is_indexable, 0) != 1), 0) AS non_indexable,
                COALESCE(SUM(CASE WHEN fetch_status NOT IN ('network-error', 'blocked-robots')
                                  THEN COALESCE(response_time_ms, 0) ELSE 0 END), 0) AS total_ms
             FROM pages WHERE session_id = ?`,
        )
        .get(sessionId) as Record<string, number>;

    const statusCodes: Record<string, number> = {};
    for (const r of db
        .prepare(
            `SELECT (status_code / 100) AS cls, COUNT(*) AS n FROM pages
             WHERE session_id = ? AND status_code IS NOT NULL GROUP BY cls ORDER BY cls`,
        )
        .all(sessionId) as { cls: number; n: number }[]) {
        statusCodes[`${r.cls}xx`] = r.n;
    }

    const contentTypes: Record<string, number> = {};
    for (const r of db
        .prepare(
            `SELECT LOWER(TRIM(CASE WHEN INSTR(content_type, ';') > 0
                                    THEN SUBSTR(content_type, 1, INSTR(content_type, ';') - 1)
                                    ELSE content_type END)) AS mime, COUNT(*) AS n
             FROM pages
             WHERE session_id = ? AND content_type IS NOT NULL AND content_type != ''
             GROUP BY mime ORDER BY mime`,
        )
        .all(sessionId) as { mime: string; n: number }[]) {
        contentTypes[r.mime] = r.n;
    }

    const depths: Record<string, number> = {};
    for (const r of db
        .prepare(
            `SELECT crawl_depth AS depth, COUNT(*) AS n FROM pages
             WHERE session_id = ? AND fetch_status != 'blocked-robots' AND crawl_depth >= 0 GROUP BY crawl_depth ORDER BY crawl_depth`,
        )
        .all(sessionId) as { depth: number; n: number }[]) {
        const key = depthKey(r.depth);
        depths[key] = (depths[key] ?? 0) + r.n;
    }

    return {
        pagesCrawled,
        pagesInQueue: pendingInQueue,
        errors: totals['errors'] ?? 0,
        blockedByRobots: totals['blocked'] ?? 0,
        // The last run's clock, as the engine saved it; a stored session's clock never runs. Sessions saved
        // before end times were kept stop at their end, else their last sign of life.
        startTime: session.stats?.startTime || session.startedAt || 0,
        endTime: session.stats?.endTime || session.endedAt || session.heartbeatAt || session.updatedAt,
        uniqueUrlsFound: pagesCrawled + pendingInQueue,
        indexableCount: totals['indexable'] ?? 0,
        nonIndexableCount: totals['non_indexable'] ?? 0,
        statusCodes,
        contentTypes,
        depths,
        totalResponseTimeMs: totals['total_ms'] ?? 0,
        pausedDurationMs: session.pausedDurationMs,
    };
}
