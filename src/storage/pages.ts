import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { FetchStatus, NewPage, PageData, RedirectType } from '../crawler/types.js';
import type { UrlRepo } from './urls.js';

type Row = Record<string, SQLInputValue>;

const SELECT = `
SELECT p.seq, u.url AS url, f.url AS final_url, r.url AS redirect_url,
       p.status_code, p.fetch_status, p.error_message, p.content_type, p.response_time_ms, p.crawl_depth,
       p.title, p.meta_description, p.h1, p.word_count, p.canonical, p.meta_robots, p.x_robots_tag,
       p.is_indexable, p.indexability_reasons_json, p.redirect_type,
       p.inlinks_count, p.unique_inlinks_count, p.outlinks_count, p.crawled_at, p.screenshot_path
FROM pages p
JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
LEFT JOIN urls f ON f.session_id = p.session_id AND f.id = p.final_url_id
LEFT JOIN urls r ON r.session_id = p.session_id AND r.id = p.redirect_url_id`;

const WINDOW_SQL = `${SELECT} WHERE p.session_id = ? AND p.seq > ? ORDER BY p.seq LIMIT ?`;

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
        screenshotPath: (r['screenshot_path'] as string | null) ?? null,
    };
}

const UPSERT_SQL = `INSERT INTO pages (session_id, url_id, seq, final_url_id, status_code, fetch_status, error_message,
        content_type, response_time_ms, crawl_depth, title, meta_description, h1, word_count, canonical,
        meta_robots, x_robots_tag, is_indexable, indexability_reasons_json, redirect_url_id, redirect_type,
        outlinks_count, crawled_at, screenshot_path)
     VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM pages WHERE session_id = ?),
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        outlinks_count = excluded.outlinks_count, crawled_at = excluded.crawled_at,
        screenshot_path = excluded.screenshot_path`;

export class PageRepo {
    /** upsertPage's statements, prepared on first use (they run in every buffered page op). */
    private stmts?: { seqOf: StatementSync; upsert: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
    ) {}

    private get statements(): { seqOf: StatementSync; upsert: StatementSync } {
        return (this.stmts ??= {
            seqOf: this.db.prepare('SELECT seq FROM pages WHERE session_id = ? AND url_id = ?'),
            upsert: this.db.prepare(UPSERT_SQL),
        });
    }

    /**
     * Insert or replace a page, idempotent by (session_id, url_id). A re-crawl keeps its original seq.
     * Returns the seq.
     */
    upsert(sessionId: number, page: NewPage): number {
        return this.upsertPage(sessionId, page).seq;
    }

    /**
     * Like `upsert`, also reporting whether a new row was inserted (rather than a re-crawl updated), so
     * callers can keep a page count without re-counting.
     *
     * seq invariant: a session's seqs are contiguous 1..N. A new row takes MAX(seq) + 1, an update keeps
     * its seq, a rolled-back insert takes its seq with it, and rows are only ever deleted all at once
     * (clearSession, or the session's cascade delete). `window` relies on this.
     */
    upsertPage(sessionId: number, page: NewPage): { seq: number; inserted: boolean } {
        const urlId = this.urls.intern(sessionId, page.url);
        const finalId = this.urls.intern(sessionId, page.finalUrl);
        const redirectId = page.redirectUrl ? this.urls.intern(sessionId, page.redirectUrl) : null;
        const { seqOf, upsert } = this.statements;
        const existing = seqOf.get(sessionId, urlId) as { seq: number } | undefined;
        upsert.run(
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
            page.screenshotPath,
        );
        if (existing) return { seq: existing.seq, inserted: false };
        return { seq: (seqOf.get(sessionId, urlId) as { seq: number }).seq, inserted: true };
    }

    /**
     * Insert the row only if the session has no row for its URL yet; never overwrites. Returns whether a
     * row was inserted. Used for robots-blocked rows, which must not replace a page that was fetched.
     */
    insertPageIfAbsent(sessionId: number, page: NewPage): boolean {
        const urlId = this.urls.intern(sessionId, page.url);
        const exists = this.statements.seqOf.get(sessionId, urlId);
        if (exists) return false;
        return this.upsertPage(sessionId, page).inserted;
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
     * One window of pages in seq order: rows `offset + 1 .. offset + limit`. Seqs are contiguous 1..N
     * (see upsertPage), so this seeks on the (session_id, seq) index instead of skipping `offset` rows.
     */
    window(sessionId: number, offset: number, limit: number): PageData[] {
        return this.db
            .prepare(WINDOW_SQL)
            .all(sessionId, offset, limit)
            .map((r) => toPage(r as Row));
    }

    /** EXPLAIN QUERY PLAN text of the window query, for tests. */
    explainWindow(): string {
        const rows = this.db.prepare(`EXPLAIN QUERY PLAN ${WINDOW_SQL}`).all(0, 0, 0) as Row[];
        return rows.map((r) => String(r['detail'])).join('\n');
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
            this.clearSessionInTransaction(sessionId);
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            throw e;
        } finally {
            this.urls.clearCache();
        }
    }

    /**
     * clearSession's deletes, inside a transaction the caller has open (it never BEGINs). The caller must
     * clear the url-id cache (`UrlRepo.clearCache`) after it commits or rolls back.
     */
    clearSessionInTransaction(sessionId: number): void {
        if (!this.db.isTransaction) throw new Error('clearSessionInTransaction needs an open transaction');
        for (const t of ['pages', 'links', 'queue', 'redirect_chains', 'urls']) {
            this.db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sessionId);
        }
    }
}
