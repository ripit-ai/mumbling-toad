import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { FetchStatus } from '../crawler/types.js';
import type { UrlRepo } from './urls.js';

type Row = Record<string, SQLInputValue>;

/** One `<img>` of a page, as the crawl found it. */
export interface ImageInput {
    url: string;
    /** The alt attribute's text; null when the element has no alt attribute. */
    alt: string | null;
    hasWidth: boolean;
    hasHeight: boolean;
    /** Order on the page, from 0. */
    position: number;
}

/** A fetched image response (images are not pages: they never get a `pages` row). */
export interface ImageResource {
    url: string;
    statusCode: number | null;
    fetchStatus: FetchStatus;
    errorMessage: string | null;
    contentType: string;
    /** The size the server declared (Content-Length); null when it declared none. */
    sizeBytes: number | null;
    responseTimeMs: number;
    redirectUrl: string | null;
    crawledAt: number;
}

/** One row of the Images view: an image URL, its fetched response (if any) and how pages use it. */
export interface ImageRow {
    url: string;
    statusCode: number | null;
    /** null when the image was never fetched (external, out of scope, or not yet). */
    fetchStatus: FetchStatus | null;
    contentType: string;
    sizeBytes: number | null;
    redirectUrl: string | null;
    /** Distinct pages with an <img> of it. */
    pages: number;
    /** Its uses (each <img>) with no alt text: no alt attribute, or a blank one. */
    noAlt: number;
    /** The first non-blank alt text it was given, or null. */
    alt: string | null;
}

/** An alt attribute that gives no text: missing, or only whitespace. */
const NO_ALT_SQL = "(alt IS NULL OR trim(alt) = '')";

/**
 * Every image URL of the session: those some page shows with <img>, and those fetched (a linked image may
 * only be the latter), each once, in discovery (url id) order. Takes session id three times, then the
 * lower url id bound (exclusive), limit and offset.
 */
const LIST_SQL = `
WITH ids(id) AS (
    SELECT image_url_id FROM page_images WHERE session_id = ?
    UNION
    SELECT url_id FROM images WHERE session_id = ?
)
SELECT ids.id, u.url, i.status_code, i.fetch_status, i.content_type, i.size_bytes, r.url AS redirect_url,
       (SELECT COUNT(DISTINCT page_url_id) FROM page_images pi
         WHERE pi.session_id = u.session_id AND pi.image_url_id = ids.id) AS pages,
       (SELECT COUNT(*) FROM page_images pi
         WHERE pi.session_id = u.session_id AND pi.image_url_id = ids.id AND ${NO_ALT_SQL}) AS no_alt,
       (SELECT alt FROM page_images pi
         WHERE pi.session_id = u.session_id AND pi.image_url_id = ids.id AND NOT ${NO_ALT_SQL}
         ORDER BY pi.rowid LIMIT 1) AS alt
FROM ids
JOIN urls u ON u.session_id = ? AND u.id = ids.id
LEFT JOIN images i ON i.session_id = u.session_id AND i.url_id = ids.id
LEFT JOIN urls r ON r.session_id = u.session_id AND r.id = i.redirect_url_id
WHERE ids.id > ?
ORDER BY ids.id
LIMIT ? OFFSET ?`;

/** The url id of the image at a given offset of the list. Takes session id twice, then the offset. */
const ANCHOR_SQL = `
SELECT id FROM (
    SELECT image_url_id AS id FROM page_images WHERE session_id = ?
    UNION
    SELECT url_id FROM images WHERE session_id = ?
) ORDER BY id LIMIT 1 OFFSET ?`;

const COUNT_SQL = `
SELECT COUNT(*) AS n FROM (
    SELECT image_url_id FROM page_images WHERE session_id = ?
    UNION
    SELECT url_id FROM images WHERE session_id = ?
)`;

function toRow(r: Row): ImageRow {
    return {
        url: r['url'] as string,
        statusCode: (r['status_code'] as number | null) ?? null,
        fetchStatus: (r['fetch_status'] as FetchStatus | null) ?? null,
        contentType: (r['content_type'] as string | null) ?? '',
        sizeBytes: (r['size_bytes'] as number | null) ?? null,
        redirectUrl: (r['redirect_url'] as string | null) ?? null,
        pages: r['pages'] as number,
        noAlt: r['no_alt'] as number,
        alt: (r['alt'] as string | null) ?? null,
    };
}

/** The session's images: each page's <img> elements, and the fetched image responses. */
export class ImageRepo {
    /** The write statements, prepared on first use (they run in buffered crawl ops). */
    private stmts?: { deleteFrom: StatementSync; insert: StatementSync; exists: StatementSync; upsert: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
    ) {}

    private get statements() {
        return (this.stmts ??= {
            deleteFrom: this.db.prepare('DELETE FROM page_images WHERE session_id = ? AND page_url_id = ?'),
            insert: this.db.prepare(
                `INSERT INTO page_images (session_id, page_url_id, image_url_id, alt, has_width, has_height, position)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ),
            exists: this.db.prepare('SELECT 1 FROM images WHERE session_id = ? AND url_id = ?'),
            upsert: this.db.prepare(
                `INSERT INTO images (session_id, url_id, status_code, fetch_status, error_message, content_type, size_bytes,
                                     response_time_ms, redirect_url_id, crawled_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (session_id, url_id) DO UPDATE SET
                    status_code = excluded.status_code, fetch_status = excluded.fetch_status,
                    error_message = excluded.error_message, content_type = excluded.content_type,
                    size_bytes = excluded.size_bytes, response_time_ms = excluded.response_time_ms,
                    redirect_url_id = excluded.redirect_url_id, crawled_at = excluded.crawled_at`,
            ),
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

    /** Replace the <img> elements recorded for `pageUrl` with `images` (none given: none kept). */
    replaceForPage(sessionId: number, pageUrl: string, images: readonly ImageInput[]): void {
        this.inTransaction(() => {
            const pageId = this.urls.intern(sessionId, pageUrl);
            const { deleteFrom, insert } = this.statements;
            deleteFrom.run(sessionId, pageId);
            for (const i of images) {
                insert.run(
                    sessionId, pageId, this.urls.intern(sessionId, i.url), i.alt, i.hasWidth ? 1 : 0, i.hasHeight ? 1 : 0, i.position,
                );
            }
        });
    }

    /** Record a fetched image response, replacing an earlier one for its URL. True when it is the URL's first. */
    upsertResource(sessionId: number, r: ImageResource): boolean {
        let inserted = false;
        this.inTransaction(() => {
            const urlId = this.urls.intern(sessionId, r.url);
            const redirectId = r.redirectUrl ? this.urls.intern(sessionId, r.redirectUrl) : null;
            const { exists, upsert } = this.statements;
            inserted = exists.get(sessionId, urlId) === undefined;
            upsert.run(
                sessionId, urlId, r.statusCode, r.fetchStatus, r.errorMessage, r.contentType, r.sizeBytes, r.responseTimeMs,
                redirectId, r.crawledAt,
            );
        });
        return inserted;
    }

    /** The <img> elements recorded for a page, in page order. */
    forPage(sessionId: number, pageUrl: string): ImageInput[] {
        const pageId = this.urls.idOf(sessionId, pageUrl);
        if (pageId === undefined) return [];
        return (
            this.db
                .prepare(
                    `SELECT u.url, pi.alt, pi.has_width, pi.has_height, pi.position FROM page_images pi
                     JOIN urls u ON u.session_id = pi.session_id AND u.id = pi.image_url_id
                     WHERE pi.session_id = ? AND pi.page_url_id = ? ORDER BY pi.position, pi.rowid`,
                )
                .all(sessionId, pageId) as Row[]
        ).map((r) => ({
            url: r['url'] as string,
            alt: (r['alt'] as string | null) ?? null,
            hasWidth: r['has_width'] === 1,
            hasHeight: r['has_height'] === 1,
            position: r['position'] as number,
        }));
    }

    /** Distinct image URLs: shown by some page, or fetched. */
    count(sessionId: number): number {
        return (this.db.prepare(COUNT_SQL).get(sessionId, sessionId) as { n: number }).n;
    }

    /** Fetched image responses. */
    countFetched(sessionId: number): number {
        return (this.db.prepare('SELECT COUNT(*) AS n FROM images WHERE session_id = ?').get(sessionId) as { n: number }).n;
    }

    /**
     * Rows `offset + 1 .. offset + limit` of the image list, in discovery order. The offset is walked over
     * the bare ids (cheap), so the per-image counts are computed for the rows shown only.
     */
    window(sessionId: number, offset: number, limit: number): ImageRow[] {
        const first = this.db.prepare(ANCHOR_SQL).get(sessionId, sessionId, Math.max(0, offset)) as { id: number } | undefined;
        if (!first) return [];
        return (this.db.prepare(LIST_SQL).all(sessionId, sessionId, sessionId, first.id - 1, limit, 0) as Row[]).map(toRow);
    }

    /** Every image row in discovery order, read in batches keyed on the url id (for exports). */
    *iterate(sessionId: number, batchSize = 5000): Generator<ImageRow> {
        const stmt = this.db.prepare(LIST_SQL);
        let after = 0;
        for (;;) {
            const rows = stmt.all(sessionId, sessionId, sessionId, after, batchSize, 0) as Row[];
            for (const r of rows) yield toRow(r);
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!['id'] as number;
        }
    }
}
