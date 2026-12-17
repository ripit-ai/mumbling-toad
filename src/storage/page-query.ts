import type { SQLInputValue } from 'node:sqlite';

export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'none';

export type SortKey =
    | 'seq' | 'url' | 'statusCode' | 'title' | 'isIndexable' | 'redirectUrl' | 'canonical' | 'responseTimeMs' | 'h1'
    | 'wordCount' | 'metaDescription' | 'contentType' | 'crawlDepth' | 'inlinksCount' | 'linkScore';

/** What the Pages view shows: filters (all combined with AND) and a sort. `{}` is crawl order, unfiltered. */
export interface PageQuery {
    search?: string;
    statusClass?: StatusClass;
    indexable?: boolean;
    html?: boolean;
    issueId?: string;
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
};

const STATUS_SQL: Record<StatusClass, string> = {
    '2xx': 'p.status_code BETWEEN 200 AND 299',
    '3xx': 'p.status_code BETWEEN 300 AND 399',
    '4xx': 'p.status_code BETWEEN 400 AND 499',
    '5xx': 'p.status_code BETWEEN 500 AND 599',
    none: "p.fetch_status IN ('network-error', 'render-error')",
};

/** The search text that filters, or undefined when the search is empty or whitespace only (ignored). */
function activeSearch(q: PageQuery): string | undefined {
    return q.search !== undefined && q.search.trim() !== '' ? q.search : undefined;
}

/** True for crawl order with no filter: the query `window` can seek by seq instead of using OFFSET. */
export function isDefaultQuery(q: PageQuery): boolean {
    return (
        activeSearch(q) === undefined &&
        q.statusClass === undefined &&
        q.indexable === undefined &&
        q.html === undefined &&
        q.issueId === undefined &&
        (q.sort === undefined || q.sort === 'seq') &&
        q.dir !== 'desc'
    );
}

/** Escapes LIKE's wildcards (`%`, `_`) and its escape character (`\`) so `s` matches literally under `ESCAPE '\'`. */
export function escapeLike(s: string): string {
    return s.replace(/[\\%_]/g, '\\$&');
}

/**
 * The WHERE clause (without the keyword) and its bound parameters for a session's pages under `q`. Every
 * user-supplied value is a bound parameter; only fixed SQL fragments are concatenated.
 */
export function buildWhere(sessionId: number, q: PageQuery): { sql: string; params: SQLInputValue[] } {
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
        parts.push(
            'EXISTS (SELECT 1 FROM page_issues i WHERE i.session_id = p.session_id AND i.url_id = p.url_id AND i.issue_id = ?)',
        );
        params.push(q.issueId);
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
