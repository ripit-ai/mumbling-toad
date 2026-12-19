import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { FetchStatus } from '../crawler/types.js';
import type { UrlRepo } from './urls.js';

type Row = Record<string, SQLInputValue>;

/** One XML sitemap file read during a crawl (an index lists other sitemaps instead of pages). */
export interface SitemapRecord {
    url: string;
    statusCode: number | null;
    fetchStatus: FetchStatus;
    errorMessage: string | null;
    /** Page URLs it lists (an index: 0). */
    urlCount: number;
    /** Bytes read, decompressed; null when nothing was read. */
    sizeBytes: number | null;
    isIndex: boolean;
    /** The sitemap index that listed it; null for a sitemap found in robots.txt or at /sitemap.xml. */
    parentUrl: string | null;
    /** Over 50,000 URLs or 50 MB: the rest was not read. */
    overLimit: boolean;
    fetchedAt: number;
}

const LIST_SQL = `
SELECT u.url, s.status_code, s.fetch_status, s.error_message, s.url_count, s.size_bytes, s.is_index, p.url AS parent_url,
       s.over_limit, s.fetched_at
FROM sitemaps s
JOIN urls u ON u.session_id = s.session_id AND u.id = s.url_id
LEFT JOIN urls p ON p.session_id = s.session_id AND p.id = s.parent_url_id
WHERE s.session_id = ?
ORDER BY s.url_id`;

/** The session's sitemaps and which of them list which URL. */
export class SitemapRepo {
    /** The write statements, prepared on first use (they run in buffered crawl ops). */
    private stmts?: { upsert: StatementSync; addUrl: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
    ) {}

    private get statements() {
        return (this.stmts ??= {
            upsert: this.db.prepare(
                `INSERT INTO sitemaps (session_id, url_id, status_code, fetch_status, error_message, url_count, size_bytes,
                                       is_index, parent_url_id, over_limit, fetched_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (session_id, url_id) DO UPDATE SET
                    status_code = excluded.status_code, fetch_status = excluded.fetch_status,
                    error_message = excluded.error_message, url_count = excluded.url_count,
                    size_bytes = excluded.size_bytes, is_index = excluded.is_index,
                    parent_url_id = excluded.parent_url_id, over_limit = excluded.over_limit,
                    fetched_at = excluded.fetched_at`,
            ),
            addUrl: this.db.prepare('INSERT OR IGNORE INTO sitemap_urls (session_id, url_id, sitemap_url_id) VALUES (?, ?, ?)'),
        });
    }

    /** Run `fn` in the open transaction (a write-buffer op), else in a transaction of its own. */
    private inTransaction(fn: () => void): void {
        if (this.db.isTransaction) {
            fn();
            return;
        }
        this.db.exec('BEGIN IMMEDIATE');
        try {
            fn();
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            this.urls.clearCache();
            throw e;
        }
    }

    /** Record a sitemap, replacing an earlier record of its URL. */
    upsert(sessionId: number, r: SitemapRecord): void {
        this.inTransaction(() => {
            const urlId = this.urls.intern(sessionId, r.url);
            const parentId = r.parentUrl ? this.urls.intern(sessionId, r.parentUrl) : null;
            this.statements.upsert.run(
                sessionId, urlId, r.statusCode, r.fetchStatus, r.errorMessage, r.urlCount, r.sizeBytes, r.isIndex ? 1 : 0,
                parentId, r.overLimit ? 1 : 0, r.fetchedAt,
            );
        });
    }

    /** Record that `sitemapUrl` lists each of `urls` (already recorded pairs are kept once). */
    addUrls(sessionId: number, sitemapUrl: string, urls: readonly string[]): void {
        if (urls.length === 0) return;
        this.inTransaction(() => {
            const sitemapId = this.urls.intern(sessionId, sitemapUrl);
            const { addUrl } = this.statements;
            for (const url of urls) addUrl.run(sessionId, this.urls.intern(sessionId, url), sitemapId);
        });
    }

    /** Every sitemap of the session, in discovery (url id) order. */
    list(sessionId: number): SitemapRecord[] {
        return (this.db.prepare(LIST_SQL).all(sessionId) as Row[]).map((r) => ({
            url: r['url'] as string,
            statusCode: (r['status_code'] as number | null) ?? null,
            fetchStatus: r['fetch_status'] as FetchStatus,
            errorMessage: (r['error_message'] as string | null) ?? null,
            urlCount: r['url_count'] as number,
            sizeBytes: (r['size_bytes'] as number | null) ?? null,
            isIndex: r['is_index'] === 1,
            parentUrl: (r['parent_url'] as string | null) ?? null,
            overLimit: r['over_limit'] === 1,
            fetchedAt: r['fetched_at'] as number,
        }));
    }

    /** The sitemaps that list `url`, in discovery order. */
    sitemapsOf(sessionId: number, url: string): string[] {
        const id = this.urls.idOf(sessionId, url);
        if (id === undefined) return [];
        return (
            this.db
                .prepare(
                    `SELECT u.url FROM sitemap_urls su
                     JOIN urls u ON u.session_id = su.session_id AND u.id = su.sitemap_url_id
                     WHERE su.session_id = ? AND su.url_id = ? ORDER BY su.sitemap_url_id`,
                )
                .all(sessionId, id) as Row[]
        ).map((r) => r['url'] as string);
    }

    /** URLs of the indexable 200 HTML pages, in crawl order (for a generated sitemap), read in seq batches. */
    *indexableUrls(sessionId: number, batchSize = 5000): Generator<string> {
        const stmt = this.db.prepare(
            `SELECT p.seq, u.url FROM pages p JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
             WHERE p.session_id = ? AND p.seq > ? AND p.fetch_status = 'ok' AND p.is_indexable = 1
               AND p.status_code BETWEEN 200 AND 299
             ORDER BY p.seq LIMIT ?`,
        );
        let after = 0;
        for (;;) {
            const rows = stmt.all(sessionId, after, batchSize) as Row[];
            for (const r of rows) yield r['url'] as string;
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!['seq'] as number;
        }
    }

    /** Sitemaps recorded. */
    count(sessionId: number): number {
        return (this.db.prepare('SELECT COUNT(*) AS n FROM sitemaps WHERE session_id = ?').get(sessionId) as { n: number }).n;
    }

    /** Distinct URLs listed by some sitemap. */
    countUrls(sessionId: number): number {
        return (
            this.db.prepare('SELECT COUNT(DISTINCT url_id) AS n FROM sitemap_urls WHERE session_id = ?').get(sessionId) as { n: number }
        ).n;
    }
}
