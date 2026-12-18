import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { compareIssues, ISSUE_BY_ID, ISSUES } from '../analysis/issues/registry.js';
import type { AnalysisHit, IssueHit } from '../analysis/issues/types.js';
import type { UrlRepo } from './urls.js';

/**
 * The `page_issues` rows. Page-scope rows (`source='page'`) are replaced whenever their page is written;
 * analysis-scope rows (`source='analysis'`) are replaced as a whole by the issues analysis.
 */
export class IssueRepo {
    private stmts?: { deletePage: StatementSync; insert: StatementSync };
    /** forPage's statement, prepared on first use: an export calls forPage for every page. */
    private forPageStmt?: StatementSync;
    private deleteAnalysisStmt?: StatementSync;

    constructor(
        private readonly db: DatabaseSync,
        readonly urls: UrlRepo,
    ) {}

    private get statements(): { deletePage: StatementSync; insert: StatementSync } {
        return (this.stmts ??= {
            deletePage: this.db.prepare("DELETE FROM page_issues WHERE session_id = ? AND url_id = ? AND source = 'page'"),
            // OR REPLACE: a hit that already exists under the other source must not violate the primary key.
            insert: this.db.prepare(
                'INSERT OR REPLACE INTO page_issues (session_id, url_id, issue_id, source, detail) VALUES (?, ?, ?, ?, ?)',
            ),
        });
    }

    /** Replace a page's page-scope issues with `hits`. */
    replaceForPage(sessionId: number, urlId: number, hits: IssueHit[]): void {
        const { deletePage, insert } = this.statements;
        deletePage.run(sessionId, urlId);
        for (const h of hits) insert.run(sessionId, urlId, h.issueId, 'page', h.detail);
    }

    /**
     * Replace every analysis-scope issue of the session at once, inside a transaction the caller has open.
     * The issues analysis writes in chunks instead (`analysisIssueIds`, `deleteAnalysisChunk`, `insertAnalysis`).
     */
    replaceAnalysis(sessionId: number, hits: AnalysisHit[]): void {
        if (!this.db.isTransaction) throw new Error('replaceAnalysis needs an open transaction');
        this.db.prepare("DELETE FROM page_issues WHERE session_id = ? AND source = 'analysis'").run(sessionId);
        this.insertAnalysis(sessionId, hits);
    }

    /**
     * The issue ids the session's analysis rows can have: every analysis-scope id of the registry, and any id
     * of the session the registry doesn't know (written by another version). Read through the issue index.
     */
    analysisIssueIds(sessionId: number): string[] {
        const ids = ISSUES.filter((d) => d.scope === 'analysis').map((d) => d.id);
        const stored = this.db.prepare('SELECT DISTINCT issue_id FROM page_issues WHERE session_id = ?').all(sessionId) as {
            issue_id: string;
        }[];
        for (const { issue_id } of stored) if (!ISSUE_BY_ID.has(issue_id)) ids.push(issue_id);
        return ids;
    }

    /**
     * Delete at most `limit` analysis rows of the session with one of `issueIds`, inside a transaction the
     * caller has open; returns how many were deleted. Each id is looked up in the issue index (a scan for
     * `source` would read every row of the session).
     */
    deleteAnalysisChunk(sessionId: number, issueIds: readonly string[], limit: number): number {
        if (!this.db.isTransaction) throw new Error('deleteAnalysisChunk needs an open transaction');
        this.deleteAnalysisStmt ??= this.db.prepare(
            `DELETE FROM page_issues WHERE rowid IN (
                SELECT rowid FROM page_issues INDEXED BY page_issues_session_issue
                WHERE session_id = ? AND issue_id = ? AND source = 'analysis' LIMIT ?)`,
        );
        let deleted = 0;
        for (const issueId of issueIds) {
            if (deleted >= limit) break;
            deleted += Number(this.deleteAnalysisStmt.run(sessionId, issueId, limit - deleted).changes);
        }
        return deleted;
    }

    /** Insert analysis-scope hits, inside a transaction the caller has open. */
    insertAnalysis(sessionId: number, hits: readonly AnalysisHit[]): void {
        if (!this.db.isTransaction) throw new Error('insertAnalysis needs an open transaction');
        const { insert } = this.statements;
        for (const h of hits) insert.run(sessionId, h.urlId, h.issueId, 'analysis', h.detail);
    }

    /** How many pages have each issue id. Ids no page has are absent. */
    counts(sessionId: number): Map<string, number> {
        const rows = this.db
            .prepare('SELECT issue_id, COUNT(*) AS n FROM page_issues WHERE session_id = ? GROUP BY issue_id')
            .all(sessionId) as { issue_id: string; n: number }[];
        return new Map(rows.map((r) => [r.issue_id, r.n]));
    }

    /** A page's issues ordered by `compareIssues`; ids missing from the registry come last, by id. */
    forPage(sessionId: number, url: string): { issueId: string; detail: string | null }[] {
        const urlId = this.urls.idOf(sessionId, url);
        if (urlId === undefined) return [];
        this.forPageStmt ??= this.db.prepare(
            'SELECT issue_id, detail FROM page_issues WHERE session_id = ? AND url_id = ? ORDER BY issue_id',
        );
        const rows = this.forPageStmt.all(sessionId, urlId) as { issue_id: string; detail: string | null }[];
        return rows
            .map((r) => ({ issueId: r.issue_id, detail: r.detail }))
            .sort((a, b) => {
                const da = ISSUE_BY_ID.get(a.issueId);
                const db = ISSUE_BY_ID.get(b.issueId);
                if (da && db) return compareIssues(da, db);
                if (da) return -1;
                if (db) return 1;
                return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
            });
    }

    /** A page's issue ids, in `forPage` order. */
    idsForUrl(sessionId: number, url: string): string[] {
        return this.forPage(sessionId, url).map((r) => r.issueId);
    }

    /**
     * Stream every issue row of the session with its page URL, in `page_issues` rowid order (keyset paged).
     * NOT INDEXED forces a rowid range scan rather than a search of an index plus a sort per batch.
     */
    *iterateAll(sessionId: number, batchSize = 5000): Generator<{ issueId: string; url: string; detail: string | null }> {
        const stmt = this.db.prepare(
            `SELECT i.rowid AS rid, i.issue_id, u.url, i.detail FROM page_issues i NOT INDEXED
             JOIN urls u ON u.session_id = i.session_id AND u.id = i.url_id
             WHERE i.session_id = ? AND i.rowid > ? ORDER BY i.rowid LIMIT ?`,
        );
        let after = 0;
        for (;;) {
            const rows = stmt.all(sessionId, after, batchSize) as {
                rid: number;
                issue_id: string;
                url: string;
                detail: string | null;
            }[];
            for (const r of rows) yield { issueId: r.issue_id, url: r.url, detail: r.detail };
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!.rid;
        }
    }
}
