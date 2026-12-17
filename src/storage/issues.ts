import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { AnalysisHit, IssueHit } from '../analysis/issues/types.js';
import type { UrlRepo } from './urls.js';

/**
 * The `page_issues` rows. Page-scope rows (`source='page'`) are replaced whenever their page is written;
 * analysis-scope rows (`source='analysis'`) are replaced as a whole by the issues analysis.
 */
export class IssueRepo {
    private stmts?: { deletePage: StatementSync; insert: StatementSync };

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

    /** Replace every analysis-scope issue of the session, inside a transaction the caller has open. */
    replaceAnalysis(sessionId: number, hits: AnalysisHit[]): void {
        if (!this.db.isTransaction) throw new Error('replaceAnalysis needs an open transaction');
        this.db.prepare("DELETE FROM page_issues WHERE session_id = ? AND source = 'analysis'").run(sessionId);
        const { insert } = this.statements;
        for (const h of hits) insert.run(sessionId, h.urlId, h.issueId, 'analysis', h.detail);
    }
}
