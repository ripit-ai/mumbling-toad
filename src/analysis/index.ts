/**
 * The post-crawl analysis phase: whole-session computations that can't be done page by page while
 * crawling (redirect chains, inlink counts, link score, issues). Runs on the main thread, so analyses read in batches and
 * yield between them to keep the TUI responsive.
 */
import type { Store } from '../storage/store.js';
import { analysisTransaction } from './transaction.js';
import { inlinkCounts } from './inlink-counts.js';
import { issuesAnalysis } from './issue-analysis.js';
import { linkScore } from './link-score.js';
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
export const ANALYSES: readonly Analysis[] = [redirectChains, inlinkCounts, linkScore, issuesAnalysis];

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
 * Every status write, like every analysis write, re-checks the lock under `BEGIN IMMEDIATE`: a session
 * locked by another live process is refused with a SessionLockedError and nothing is written. That
 * check is owner-guarded when this process holds the lock (a takeover makes the other process the
 * owner) and unlocked-guarded otherwise (`a` on a read-only session). The lock is never taken here.
 * An aborted `signal` (the engine's heartbeat lost the lock) stops before the next analysis.
 */
export async function runAnalyses(
    store: Store,
    sessionId: number,
    onProgress: (p: AnalysisProgress) => void,
    analyses: readonly Analysis[] = ANALYSES,
    signal?: AbortSignal,
): Promise<void> {
    store.buffer.flush();
    const setStatus = (patch: Parameters<Store['sessions']['update']>[1]) =>
        analysisTransaction(store, sessionId, () => store.sessions.update(sessionId, patch));
    setStatus({ analysisStatus: 'running' });
    try {
        const total = analyses.length;
        for (const [i, analysis] of analyses.entries()) {
            signal?.throwIfAborted();
            const report = (pct: number) =>
                onProgress({ index: i + 1, total, label: analysis.label, pct: Math.max(0, Math.min(100, Math.round(pct))) });
            report(0);
            await analysis.run({ store, sessionId, progress: report });
        }
    } catch (err) {
        try {
            setStatus({ analysisStatus: 'failed' });
        } catch {
            // Keep the original error (also when the lock was lost: the status is no longer ours to write).
        }
        throw err;
    }
    setStatus({ analysisStatus: 'done', analysisCompletedAt: Date.now() });
}
