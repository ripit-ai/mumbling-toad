import type { Analysis } from './index.js';
import { architectureHits, canonicalHits, duplicateHits, linkHits, redirectHits } from './issues/cross-page.js';
import { ISSUE_BY_ID, runPageChecks } from './issues/registry.js';
import type { AnalysisHit } from './issues/types.js';
import { analysisTransaction, yieldToEventLoop } from './transaction.js';

/** Page rows re-checked per transaction before yielding to the event loop. */
const BATCH_SIZE = 5000;
/** Progress when the page re-check is done, and when the producers are. */
const PAGES_DONE = 50;
const PRODUCERS_DONE = 90;

/** The cross-page producers, in the order they run. */
const PRODUCERS = [duplicateHits, linkHits, redirectHits, canonicalHits, architectureHits];

/**
 * Throw if a hit is not of an analysis-scope issue: `replaceAnalysis` inserts with OR REPLACE, so a
 * page-scope id would overwrite the page's own row and then be deleted on the next analysis run.
 */
export function assertAnalysisScope(hits: readonly AnalysisHit[]): void {
    for (const h of hits) {
        if (ISSUE_BY_ID.get(h.issueId)?.scope !== 'analysis') {
            throw new Error(`Not an analysis-scope issue: ${h.issueId}`);
        }
    }
}

/**
 * Recomputes every issue of the session: re-runs the page checks on each stored page (so threshold
 * changes apply to old sessions), then replaces the analysis-scope issues (duplicates, links to broken
 * or redirecting URLs, redirect chains, canonical targets, orphan and single-inlink pages). Runs after
 * the redirect chains and inlink counts analyses, whose results it reads.
 */
export const issuesAnalysis: Analysis = {
    id: 'issues',
    label: 'Issues',
    async run({ store, sessionId, progress }) {
        // Seqs are contiguous 1..N, so MAX(seq) is the page count (like redirect-chains, a direct read).
        const total = (store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM pages WHERE session_id = ?').get(sessionId) as {
            m: number;
        }).m;
        for (let after = 0; after < total; after += BATCH_SIZE) {
            const pages = store.pages.window(sessionId, after, BATCH_SIZE);
            analysisTransaction(store, sessionId, () => {
                for (const p of pages) {
                    store.issues.replaceForPage(sessionId, store.urls.idOf(sessionId, p.url)!, runPageChecks(p));
                }
            });
            progress(((after + pages.length) / total) * PAGES_DONE);
            await yieldToEventLoop();
        }
        progress(PAGES_DONE);

        const hits: AnalysisHit[] = [];
        for (const [i, produce] of PRODUCERS.entries()) {
            // A loop, not push(...): a spread of a very large array overflows the call stack.
            for (const h of await produce(store, sessionId)) hits.push(h);
            progress(PAGES_DONE + ((i + 1) / PRODUCERS.length) * (PRODUCERS_DONE - PAGES_DONE));
        }
        assertAnalysisScope(hits);

        analysisTransaction(store, sessionId, () => store.issues.replaceAnalysis(sessionId, hits));
        progress(100);
    },
};
