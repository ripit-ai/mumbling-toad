import type { Analysis } from './index.js';
import { architectureHits, canonicalHits, duplicateHits, imageHits, linkHits, redirectHits, sitemapHits } from './issues/cross-page.js';
import { ISSUE_BY_ID, runPageChecks } from './issues/registry.js';
import { exactDuplicateHits, nearDuplicateHits } from './issues/content-hits.js';
import { hreflangHits } from './issues/hreflang-hits.js';
import type { AnalysisHit } from './issues/types.js';
import type { Store } from '../storage/store.js';
import { analysisTransaction, yieldToEventLoop } from './transaction.js';

/** Page rows re-checked per transaction before yielding to the event loop (about 55 ms at 100k pages). */
const BATCH_SIZE = 1000;
/** Analysis rows deleted or inserted per transaction before yielding to the event loop. */
const WRITE_CHUNK = 5000;
/** Progress when the page re-check is done, and when the producers are. */
const PAGES_DONE = 50;
const PRODUCERS_DONE = 90;

/** The cross-page producers, in the order they run. */
/** Issues that need the link graph, which a list crawl (no links followed) does not build. */
export const LIST_MODE_SKIPPED_ISSUES: ReadonlySet<string> = new Set([
    'arch-orphan', 'arch-single-inlink', 'canonical-unlinked', 'sitemap-orphan',
    // No alternates are queued in a list crawl, so their targets are only judged when listed themselves.
    'hreflang-target-not-ok', 'hreflang-missing-return', 'hreflang-target-noindex', 'hreflang-target-canonicalised',
]);

const PRODUCERS = [
    duplicateHits, exactDuplicateHits, nearDuplicateHits, linkHits, imageHits, sitemapHits, redirectHits, canonicalHits, hreflangHits, architectureHits,
];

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
 * Replace the session's analysis rows with `hits`: delete the old rows, then insert the new ones, each in
 * transactions of at most WRITE_CHUNK rows (each re-checking the session lock), yielding between them. Until
 * it finishes, the Issues view can count a partial set; a run cut short is made whole by the next analysis.
 */
export async function writeAnalysisHits(store: Store, sessionId: number, hits: readonly AnalysisHit[]): Promise<void> {
    const ids = store.issues.analysisIssueIds(sessionId);
    for (let deleted = WRITE_CHUNK; deleted === WRITE_CHUNK; ) {
        analysisTransaction(store, sessionId, () => {
            deleted = store.issues.deleteAnalysisChunk(sessionId, ids, WRITE_CHUNK);
        });
        await yieldToEventLoop();
    }
    for (let i = 0; i < hits.length; i += WRITE_CHUNK) {
        analysisTransaction(store, sessionId, () => store.issues.insertAnalysis(sessionId, hits.slice(i, i + WRITE_CHUNK)));
        await yieldToEventLoop();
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

        const listMode = store.sessions.get(sessionId)?.mode === 'list';
        await writeAnalysisHits(store, sessionId, listMode ? hits.filter((h) => !LIST_MODE_SKIPPED_ISSUES.has(h.issueId)) : hits);
        progress(100);
    },
};
