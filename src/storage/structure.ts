/** The crawled URLs as folders, read from the database one folder at a time. */
import type { DatabaseSync } from 'node:sqlite';
import { ISSUES } from '../analysis/issues/registry.js';
import type { IssueType } from '../analysis/issues/types.js';
import { prefixRange } from './page-query.js';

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

/**
 * The entries of one level. `rest` is each URL's text after the level's start; up to its first `/` (before any `?`) it
 * is a folder, and without one a page. At the top level that `/` is the one after the host.
 */
const entriesSql = (slash: string, where: string) => `
WITH rows AS (
    SELECT u.id, p.is_indexable, substr(u.url, $start) AS rest
    FROM urls u JOIN pages p ON p.session_id = u.session_id AND p.url_id = u.id
    WHERE u.session_id = $session ${where}
), cut AS (
    SELECT id, is_indexable, rest, ${slash} AS slash FROM rows
), counted AS (
    SELECT CASE WHEN slash > 0 THEN substr(rest, 1, slash) ELSE rest END AS name, slash > 0 AS is_folder, is_indexable,
        (SELECT SUM(CASE WHEN i.issue_id IN (${idsOf('issue')}) THEN 1 WHEN i.issue_id IN (${idsOf('warning')}) THEN ${PACK} ELSE 0 END)
         FROM page_issues i WHERE i.session_id = $session AND i.url_id = cut.id) AS hits
    FROM cut
)
SELECT name, is_folder, COUNT(*) AS urls, COALESCE(SUM(is_indexable), 0) AS indexable,
    COALESCE(SUM(hits % ${PACK}), 0) AS issues, COALESCE(SUM(hits / ${PACK}), 0) AS warnings, COUNT(*) OVER () AS total
FROM counted GROUP BY is_folder, name ORDER BY is_folder DESC, urls DESC, name LIMIT $limit`;

const FOLDER_SQL = entriesSql("instr(CASE WHEN instr(rest, '?') > 0 THEN substr(rest, 1, instr(rest, '?') - 1) ELSE rest END, '/')", 'AND u.url >= $from AND u.url < $to');
const ORIGINS_SQL = entriesSql("instr(rest, '://') + 2 + instr(substr(rest, instr(rest, '://') + 3), '/')", '');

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
            found = this.db.prepare(FOLDER_SQL).all({ ...level, $from: from, $to: to, $start: folder.length + 1 });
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
}
