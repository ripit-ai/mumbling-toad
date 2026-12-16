/**
 * The post-crawl analysis phase: whole-session computations that can't be done page by page while
 * crawling (redirect chains, inlink counts). Runs on the main thread, so analyses read in batches and
 * yield between them to keep the TUI responsive.
 */
import type { Store } from '../storage/store.js';
import { assertUnlocked } from './transaction.js';
import { inlinkCounts } from './inlink-counts.js';
import { redirectChains } from './redirect-chains.js';

export interface AnalysisContext {
    store: Store;
    sessionId: number;
    /** Report this analysis's progress, 0–100. */
    progress: (pct: number) => void;
}

export interface Analysis {
    id: string;
    label: string;
    run(ctx: AnalysisContext): Promise<void>;
}

/** Every analysis, in the order they run. */
export const ANALYSES: readonly Analysis[] = [redirectChains, inlinkCounts];

export interface AnalysisProgress {
    /** 1-based position of the running analysis. */
    index: number;
    total: number;
    label: string;
    pct: number;
}

/**
 * Run `analyses` over a session. Flushes the write buffer first, then sets `analysisStatus` to
 * `running`, and to `done` (with `analysisCompletedAt`) or `failed` (the error is rethrown).
 * A session locked by another live process is refused with a SessionLockedError before anything is
 * written; the lock is never taken here (an engine of this process may hold it).
 */
export async function runAnalyses(
    store: Store,
    sessionId: number,
    onProgress: (p: AnalysisProgress) => void,
    analyses: readonly Analysis[] = ANALYSES,
): Promise<void> {
    store.buffer.flush();
    assertUnlocked(store, sessionId);
    store.sessions.update(sessionId, { analysisStatus: 'running' });
    try {
        const total = analyses.length;
        for (const [i, analysis] of analyses.entries()) {
            const report = (pct: number) =>
                onProgress({ index: i + 1, total, label: analysis.label, pct: Math.max(0, Math.min(100, Math.round(pct))) });
            report(0);
            await analysis.run({ store, sessionId, progress: report });
        }
    } catch (err) {
        try {
            store.sessions.update(sessionId, { analysisStatus: 'failed' });
        } catch {
            // Keep the original error.
        }
        throw err;
    }
    store.sessions.update(sessionId, { analysisStatus: 'done', analysisCompletedAt: Date.now() });
}
