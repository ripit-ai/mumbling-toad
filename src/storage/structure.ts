/** The crawled URLs as folders, read from the database one folder at a time. */
import type { DatabaseSync } from 'node:sqlite';
import { ISSUES } from '../analysis/issues/registry.js';
import type { IssueType } from '../analysis/issues/types.js';
import { isLargeFolder, prefixRange } from './page-query.js';

export interface StructureEntry {
    /** A page's URL; a folder's prefix, which ends in `/`. */
    url: string;
    /** Its part of the address: `blog/` for a folder, `post?x=1` for a page, `./` for the folder's own page. */
    name: string;
    isFolder: boolean;
    /** Rows in it, at any depth (1 for a page). */
    urls: number;
    indexable: number;
    /** Hits of that type on those rows: a page can have several. */
    issues: number;
    warnings: number;
}

const idsOf = (type: IssueType) => ISSUES.filter((d) => d.type === type).map((d) => `'${d.id}'`).join(', ');
/** Two counts in one number, so each page's issues are looked up once. No page has this many issue ids. */
const PACK = 100_000;
const HITS = `SUM(CASE WHEN i.issue_id IN (${idsOf('issue')}) THEN 1 WHEN i.issue_id IN (${idsOf('warning')}) THEN ${PACK} ELSE 0 END)`;
const HITS_SQL = `SELECT i.url_id AS id, ${HITS} AS hits FROM page_issues i WHERE i.session_id = ? GROUP BY i.url_id`;

/**
 * The entries of one level. `rest` is each URL's text after the level's start; up to its first `/` (before any `?`) it
 * is a folder, and without one a page. At the top level that `/` is the one after the host.
 */
const entriesSql = (slash: string, from: string, where: string) => `
WITH rows AS (
    SELECT u.id, p.is_indexable, substr(u.url, $start) AS rest
    ${from} ${where}
), cut AS (
    SELECT id, is_indexable, rest, ${slash} AS slash FROM rows
), counted AS (
    SELECT CASE WHEN slash > 0 THEN substr(rest, 1, slash) ELSE rest END AS name, slash > 0 AS is_folder, is_indexable,
        (SELECT ${HITS}
         FROM page_issues i WHERE i.session_id = $session AND i.url_id = cut.id) AS hits
    FROM cut
)
SELECT name, is_folder, COUNT(*) AS urls, COALESCE(SUM(is_indexable), 0) AS indexable,
    COALESCE(SUM(hits % ${PACK}), 0) AS issues, COALESCE(SUM(hits / ${PACK}), 0) AS warnings, COUNT(*) OVER () AS total
FROM counted GROUP BY is_folder, name ORDER BY is_folder DESC, urls DESC, name LIMIT $limit`;

/** By address, for a folder with little of the crawl, or page by page, for one with much of it (see isLargeFolder). */
const BY_ADDRESS = 'FROM urls u JOIN pages p ON p.session_id = u.session_id AND p.url_id = u.id WHERE u.session_id = $session';
const PAGE_BY_PAGE = 'FROM pages p CROSS JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id WHERE p.session_id = $session';
const FOLDER_SLASH = "instr(CASE WHEN instr(rest, '?') > 0 THEN substr(rest, 1, instr(rest, '?') - 1) ELSE rest END, '/')";
const SMALL_FOLDER_SQL = entriesSql(FOLDER_SLASH, BY_ADDRESS, 'AND u.url >= $from AND u.url < $to');
const LARGE_FOLDER_SQL = entriesSql(FOLDER_SLASH, PAGE_BY_PAGE, 'AND +u.url >= $from AND +u.url < $to');
const ORIGINS_SQL = entriesSql("instr(rest, '://') + 2 + instr(substr(rest, instr(rest, '://') + 3), '/')", PAGE_BY_PAGE, '');

/** One crawled URL and what counts for the folders it is in. */
export interface StructureUrl {
    url: string;
    indexable: number;
    issues: number;
    warnings: number;
}

export class StructureRepo {
    constructor(private readonly db: DatabaseSync) {}

    /**
     * What `folder` holds (the origins for null): folders first, those with most URLs first, then pages by address.
     * At most `limit` entries; `total` counts them all.
     */
    children(sessionId: number, folder: string | null, limit: number): { entries: StructureEntry[]; total: number } {
        const level = { $session: sessionId, $limit: limit };
        let found: unknown[];
        if (folder === null) {
            found = this.db.prepare(ORIGINS_SQL).all({ ...level, $start: 1 });
        } else {
            const [from, to] = prefixRange(folder);
            const sql = isLargeFolder(this.db, sessionId, folder) ? LARGE_FOLDER_SQL : SMALL_FOLDER_SQL;
            found = this.db.prepare(sql).all({ ...level, $from: from, $to: to, $start: folder.length + 1 });
        }
        const rows = found as { name: string; is_folder: number; urls: number; indexable: number; issues: number; warnings: number; total: number }[];
        return {
            entries: rows.map((r) => ({
                url: (folder ?? '') + r.name, name: r.name === '' ? './' : r.name, isFolder: r.is_folder === 1,
                urls: r.urls, indexable: r.indexable, issues: r.issues, warnings: r.warnings,
            })),
            total: rows[0]?.total ?? 0,
        };
    }

    /**
     * Every crawled URL by address, so that a folder's URLs come together. The counts are read first, in the order
     * they are stored: looking each up by address would take several times as long.
     */
    *inOrder(sessionId: number): Generator<StructureUrl> {
        const { last } = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS last FROM urls WHERE session_id = ?').get(sessionId) as { last: number };
        /** By URL id: 0 for a URL that wasn't crawled, else 1, plus 1 when indexable. */
        const pages = new Uint8Array(last + 1);
        const hits = new Float64Array(last + 1);
        for (const r of this.db.prepare('SELECT url_id AS id, COALESCE(is_indexable, 0) AS indexable FROM pages WHERE session_id = ?').iterate(sessionId) as Iterable<{ id: number; indexable: number }>) {
            pages[r.id] = 1 + r.indexable;
        }
        for (const r of this.db.prepare(HITS_SQL).iterate(sessionId) as Iterable<{ id: number; hits: number }>) hits[r.id] = r.hits;
        for (const r of this.db.prepare('SELECT id, url FROM urls WHERE session_id = ? ORDER BY url').iterate(sessionId) as Iterable<{ id: number; url: string }>) {
            if (pages[r.id] === 0) continue;
            yield { url: r.url, indexable: pages[r.id]! - 1, issues: hits[r.id]! % PACK, warnings: Math.floor(hits[r.id]! / PACK) };
        }
    }
}
