import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { FetchStatus, NewPage, PageData, RedirectType } from '../crawler/types.js';
import type { UrlRepo } from './urls.js';

type Row = Record<string, SQLInputValue>;

const SELECT = `
SELECT p.seq, u.url AS url, f.url AS final_url, r.url AS redirect_url,
       p.status_code, p.fetch_status, p.error_message, p.content_type, p.response_time_ms, p.crawl_depth,
       p.title, p.meta_description, p.h1, p.word_count, p.canonical, p.meta_robots, p.x_robots_tag,
       p.is_indexable, p.indexability_reasons_json, p.redirect_type,
       p.inlinks_count, p.unique_inlinks_count, p.outlinks_count, p.crawled_at
FROM pages p
JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
LEFT JOIN urls f ON f.session_id = p.session_id AND f.id = p.final_url_id
LEFT JOIN urls r ON r.session_id = p.session_id AND r.id = p.redirect_url_id`;

function toPage(r: Row): PageData {
    return {
        seq: r['seq'] as number,
        url: r['url'] as string,
        finalUrl: (r['final_url'] as string | null) ?? (r['url'] as string),
        statusCode: r['status_code'] as number | null,
        fetchStatus: r['fetch_status'] as FetchStatus,
        errorMessage: r['error_message'] as string | null,
        contentType: (r['content_type'] as string | null) ?? '',
        responseTimeMs: (r['response_time_ms'] as number | null) ?? 0,
        crawlDepth: (r['crawl_depth'] as number | null) ?? 0,
        title: (r['title'] as string | null) ?? '',
        metaDescription: (r['meta_description'] as string | null) ?? '',
        h1: (r['h1'] as string | null) ?? '',
        wordCount: (r['word_count'] as number | null) ?? 0,
        canonical: (r['canonical'] as string | null) ?? '',
        metaRobots: (r['meta_robots'] as string | null) ?? '',
        xRobotsTag: (r['x_robots_tag'] as string | null) ?? '',
        isIndexable: r['is_indexable'] === 1,
        indexabilityReasons: r['indexability_reasons_json']
            ? (JSON.parse(r['indexability_reasons_json'] as string) as string[])
            : [],
        redirectUrl: r['redirect_url'] as string | null,
        redirectType: r['redirect_type'] as RedirectType | null,
        inlinksCount: r['inlinks_count'] as number | null,
        uniqueInlinksCount: r['unique_inlinks_count'] as number | null,
        outlinksCount: r['outlinks_count'] as number | null,
        crawledAt: (r['crawled_at'] as number | null) ?? 0,
    };
}

export class PageRepo {
    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
    ) {}

    /**
     * Insert or replace a page, idempotent by (session_id, url_id). A re-crawl keeps its original seq.
     * Returns the seq.
     */
    upsert(sessionId: number, page: NewPage): number {
        const urlId = this.urls.intern(sessionId, page.url);
        const finalId = this.urls.intern(sessionId, page.finalUrl);
        const redirectId = page.redirectUrl ? this.urls.intern(sessionId, page.redirectUrl) : null;
        this.db
            .prepare(
                `INSERT INTO pages (session_id, url_id, seq, final_url_id, status_code, fetch_status, error_message,
                    content_type, response_time_ms, crawl_depth, title, meta_description, h1, word_count, canonical,
                    meta_robots, x_robots_tag, is_indexable, indexability_reasons_json, redirect_url_id, redirect_type,
                    outlinks_count, crawled_at)
                 VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM pages WHERE session_id = ?),
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (session_id, url_id) DO UPDATE SET
                    final_url_id = excluded.final_url_id, status_code = excluded.status_code,
                    fetch_status = excluded.fetch_status, error_message = excluded.error_message,
                    content_type = excluded.content_type, response_time_ms = excluded.response_time_ms,
                    crawl_depth = excluded.crawl_depth, title = excluded.title,
                    meta_description = excluded.meta_description, h1 = excluded.h1, word_count = excluded.word_count,
                    canonical = excluded.canonical, meta_robots = excluded.meta_robots,
                    x_robots_tag = excluded.x_robots_tag, is_indexable = excluded.is_indexable,
                    indexability_reasons_json = excluded.indexability_reasons_json,
                    redirect_url_id = excluded.redirect_url_id, redirect_type = excluded.redirect_type,
                    outlinks_count = excluded.outlinks_count, crawled_at = excluded.crawled_at`,
            )
            .run(
                sessionId,
                urlId,
                sessionId,
                finalId,
                page.statusCode,
                page.fetchStatus,
                page.errorMessage,
                page.contentType,
                page.responseTimeMs,
                page.crawlDepth,
                page.title,
                page.metaDescription,
                page.h1,
                page.wordCount,
                page.canonical,
                page.metaRobots,
                page.xRobotsTag,
                page.isIndexable ? 1 : 0,
                JSON.stringify(page.indexabilityReasons),
                redirectId,
                page.redirectType,
                page.outlinksCount,
                page.crawledAt,
            );
        const row = this.db.prepare('SELECT seq FROM pages WHERE session_id = ? AND url_id = ?').get(sessionId, urlId) as {
            seq: number;
        };
        return row.seq;
    }

    count(sessionId: number): number {
        return (this.db.prepare('SELECT COUNT(*) AS n FROM pages WHERE session_id = ?').get(sessionId) as { n: number }).n;
    }

    countFetched(sessionId: number): number {
        return (
            this.db
                .prepare("SELECT COUNT(*) AS n FROM pages WHERE session_id = ? AND fetch_status != 'blocked-robots'")
                .get(sessionId) as { n: number }
        ).n;
    }

    /**
     * One window of pages in seq order. The OFFSET is applied in a subquery on the covering
     * (session_id, seq) index, so deep windows (follow mode at the end of a 100k-row session) don't
     * join every skipped row.
     */
    window(sessionId: number, offset: number, limit: number): PageData[] {
        return this.db
            .prepare(
                `${SELECT} WHERE p.session_id = ? AND p.seq >= (
                    SELECT seq FROM pages WHERE session_id = ? ORDER BY seq LIMIT 1 OFFSET ?
                 ) ORDER BY p.seq LIMIT ?`,
            )
            .all(sessionId, sessionId, offset, limit)
            .map((r) => toPage(r as Row));
    }

    getByUrl(sessionId: number, url: string): PageData | undefined {
        const r = this.db.prepare(`${SELECT} WHERE p.session_id = ? AND u.url = ?`).get(sessionId, url);
        return r ? toPage(r as Row) : undefined;
    }

    /** Stream all pages in seq order using keyset pagination. */
    *iterate(sessionId: number, batchSize = 5000): Generator<PageData> {
        let after = 0;
        for (;;) {
            const rows = this.db
                .prepare(`${SELECT} WHERE p.session_id = ? AND p.seq > ? ORDER BY p.seq LIMIT ?`)
                .all(sessionId, after, batchSize)
                .map((r) => toPage(r as Row));
            for (const p of rows) yield p;
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!.seq;
        }
    }

    /** Delete all crawl data for a session (the session row itself is kept), in its own transaction. */
    clearSession(sessionId: number): void {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            for (const t of ['pages', 'links', 'queue', 'redirect_chains', 'urls']) {
                this.db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sessionId);
            }
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            throw e;
        }
        this.urls.clearCache();
    }
}
