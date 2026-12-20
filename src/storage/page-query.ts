import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'none';

export type SortKey =
    | 'seq' | 'url' | 'statusCode' | 'title' | 'isIndexable' | 'redirectUrl' | 'canonical' | 'responseTimeMs' | 'h1'
    | 'wordCount' | 'metaDescription' | 'contentType' | 'crawlDepth' | 'inlinksCount' | 'linkScore' | 'inSitemap' | 'htmlBytes';

/** What the Pages view shows: filters (all combined with AND) and a sort. `{}` is crawl order, unfiltered. */
export interface PageQuery {
    search?: string;
    statusClass?: StatusClass;
    indexable?: boolean;
    html?: boolean;
    issueId?: string;
    /** Only pages that show this image (an <img> of it). */
    imageUrl?: string;
    /** Only URLs that start with this: a folder of the Structure view. */
    folder?: string;
    sort?: SortKey;
    dir?: 'asc' | 'desc';
}

/**
 * The only SQL a sort key can become. `p` is pages, `u` the page's url, `r` its redirect target url (the
 * aliases of PageRepo's SELECT). Never interpolate a sort key that is not a key of this map.
 */
export const SORT_SQL: Record<SortKey, string> = {
    seq: 'p.seq',
    url: 'u.url',
    statusCode: 'p.status_code',
    title: 'p.title',
    isIndexable: 'p.is_indexable',
    redirectUrl: 'r.url',
    canonical: 'p.canonical',
    responseTimeMs: 'p.response_time_ms',
    h1: 'p.h1',
    wordCount: 'p.word_count',
    metaDescription: 'p.meta_description',
    contentType: 'p.content_type',
    crawlDepth: 'p.crawl_depth',
    inlinksCount: 'p.inlinks_count',
    linkScore: 'p.link_score',
    inSitemap: 'in_sitemap',
    htmlBytes: 'p.html_bytes',
};

const STATUS_SQL: Record<StatusClass, string> = {
    '2xx': 'p.status_code BETWEEN 200 AND 299',
    '3xx': 'p.status_code BETWEEN 300 AND 399',
    '4xx': 'p.status_code BETWEEN 400 AND 499',
    '5xx': 'p.status_code BETWEEN 500 AND 599',
    none: "p.fetch_status IN ('network-error', 'render-error')",
};

/** Longest search, in characters, that filters; the rest is dropped (SQLite rejects very long LIKE patterns). */
export const MAX_SEARCH_LENGTH = 500;

/**
 * The search text that filters: NULs stripped (SQLite's LIKE would stop at one) and capped at
 * MAX_SEARCH_LENGTH code points. Undefined when what is left is empty or whitespace only (ignored).
 */
function activeSearch(q: PageQuery): string | undefined {
    if (q.search === undefined) return undefined;
    const s = Array.from(q.search.replace(/\0/g, '')).slice(0, MAX_SEARCH_LENGTH).join('');
    return s.trim() !== '' ? s : undefined;
}

/** True when `q` filters rows (sort aside): the count needs the WHERE clause. */
export function hasFilters(q: PageQuery): boolean {
    return (
        activeSearch(q) !== undefined ||
        q.statusClass !== undefined ||
        q.indexable !== undefined ||
        q.html !== undefined ||
        q.issueId !== undefined ||
        q.imageUrl !== undefined ||
        q.folder !== undefined
    );
}

/** True for crawl order with no filter: the query `window` can seek by seq instead of using OFFSET. */
export function isDefaultQuery(q: PageQuery): boolean {
    return !hasFilters(q) && (q.sort === undefined || q.sort === 'seq') && q.dir !== 'desc';
}

/** Escapes LIKE's wildcards (`%`, `_`) and its escape character (`\`) so `s` matches literally under `ESCAPE '\'`. */
export function escapeLike(s: string): string {
    return s.replace(/[\\%_]/g, '\\$&');
}

/** The range of strings that start with `prefix`: `[from, to)` in SQLite's byte order. Unlike LIKE, case counts and an index helps. */
export function prefixRange(prefix: string): [from: string, to: string] {
    // '0' is the character after '/'.
    return [prefix, prefix.endsWith('/') ? `${prefix.slice(0, -1)}0` : `${prefix}\u{10ffff}`];
}

/** A folder with over one in this many of the session's URLs is read in crawl order. */
const LARGE_FOLDER_SHARE = 10;

/**
 * Whether a folder holds so much of a session that its URLs are better found by going through the session's pages:
 * the index on addresses visits pages in address order, all over the database, which takes ten times as long.
 */
export function isLargeFolder(db: DatabaseSync, sessionId: number, folder: string): boolean {
    const { last } = db.prepare('SELECT COALESCE(MAX(id), 0) AS last FROM urls WHERE session_id = ?').get(sessionId) as { last: number };
    const enough = Math.floor(last / LARGE_FOLDER_SHARE) + 1;
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM (SELECT 1 FROM urls WHERE session_id = ? AND url >= ? AND url < ? LIMIT ?)')
        .get(sessionId, ...prefixRange(folder), enough) as { n: number };
    return n >= enough;
}

/**
 * The WHERE clause (without the keyword) and its bound parameters for a session's pages under `q`. Every
 * user-supplied value is a bound parameter; only fixed SQL fragments are concatenated. `largeFolder`: see isLargeFolder.
 */
export function buildWhere(sessionId: number, q: PageQuery, largeFolder = false): { sql: string; params: SQLInputValue[] } {
    const parts = ['p.session_id = ?'];
    const params: SQLInputValue[] = [sessionId];
    if (q.statusClass !== undefined) {
        if (!Object.hasOwn(STATUS_SQL, q.statusClass)) throw new Error(`unknown status class: ${String(q.statusClass)}`);
        parts.push(STATUS_SQL[q.statusClass]);
    }
    if (q.indexable !== undefined) parts.push(q.indexable ? 'p.is_indexable = 1' : 'p.is_indexable = 0');
    if (q.html !== undefined) parts.push(q.html ? "lower(p.content_type) LIKE '%html%'" : "p.fetch_status = 'non-html'");
    const search = activeSearch(q);
    if (search !== undefined) {
        const pattern = `%${escapeLike(search)}%`;
        parts.push("(u.url LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern);
    }
    if (q.issueId !== undefined) {
        // IN (not a correlated EXISTS) so SQLite drives from the issue's rows. INDEXED BY: without ANALYZE
        // statistics the planner would pick the covering PK index on session_id alone and scan every issue.
        parts.push(
            'p.url_id IN (SELECT url_id FROM page_issues INDEXED BY page_issues_session_issue WHERE session_id = ? AND issue_id = ?)',
        );
        params.push(sessionId, q.issueId);
    }
    if (q.imageUrl !== undefined) {
        parts.push(
            `p.url_id IN (SELECT page_url_id FROM page_images INDEXED BY page_images_session_image
                          WHERE session_id = ? AND image_url_id = (SELECT id FROM urls WHERE session_id = ? AND url = ?))`,
        );
        params.push(sessionId, sessionId, q.imageUrl);
    }
    if (q.folder !== undefined) {
        // The unary + keeps SQLite from using the index on addresses.
        parts.push(largeFolder ? '+u.url >= ? AND +u.url < ?' : 'u.url >= ? AND u.url < ?');
        params.push(...prefixRange(q.folder));
    }
    return { sql: parts.join(' AND '), params };
}

/** The ORDER BY expression list for `q` (seq breaks ties, ascending). Throws on a sort key outside SORT_SQL. */
export function buildOrderBy(q: PageQuery): string {
    const key = q.sort ?? 'seq';
    if (!Object.hasOwn(SORT_SQL, key)) throw new Error(`unknown sort key: ${String(key)}`);
    const dir = q.dir === 'desc' ? 'DESC' : 'ASC';
    return key === 'seq' ? `p.seq ${dir}` : `${SORT_SQL[key]} ${dir}, p.seq`;
}
