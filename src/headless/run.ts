/**
 * Headless mode: run a crawl (or only exports) with no interface. Progress and engine warnings go to stderr,
 * a summary and the exported paths to stdout, and the result becomes an exit code.
 */
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import { CrawlEngine, type EngineTuning } from '../crawler/engine.js';
import type { CrawlStats } from '../crawler/types.js';
import { exportChoice, type ExportChoice } from '../export/index.js';
import type { Store } from '../storage/store.js';

export type FailOn = 'high' | 'medium' | 'low';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_FAIL_ON = 2;
export const EXIT_INTERRUPTED = 130;

export interface HeadlessJob {
    store: Store;
    sessionId: number;
    /** `new`: crawl from the seeds; `resume`: continue the queue (also a prepared restart); `export-only`: no crawl. */
    mode: 'new' | 'resume' | 'export-only';
    exports: readonly ExportChoice[];
    outputDir: string;
    failOn: FailOn | null;
    stderr: (line: string) => void;
    stdout: (line: string) => void;
    /** Aborting stops the crawl, leaving the session `stopped` (resumable). */
    signal: AbortSignal;
    progressIntervalMs?: number;
    engineTuning?: EngineTuning;
}

const RANK: Record<FailOn, number> = { low: 1, medium: 2, high: 3 };

/** `pages 1,812 · queued 4,120 · errors 3 · 14/s`. */
export function formatProgress(p: { pages: number; queued: number; errors: number; perSecond: number }): string {
    const n = (v: number) => v.toLocaleString('en-US');
    return `pages ${n(p.pages)} · queued ${n(p.queued)} · errors ${n(p.errors)} · ${n(Math.round(p.perSecond))}/s`;
}

/** Page-issue rows of type `issue`, by priority. */
function issueCountsByPriority(store: Store, sessionId: number): Record<FailOn, number> {
    const out: Record<FailOn, number> = { high: 0, medium: 0, low: 0 };
    for (const [id, n] of store.issues.counts(sessionId)) {
        const def = ISSUE_BY_ID.get(id);
        if (def?.type === 'issue') out[def.priority] += n;
    }
    return out;
}

/** True when a page has an issue of type `issue` at `failOn` priority or above. */
export function failOnMatched(store: Store, sessionId: number, failOn: FailOn): boolean {
    const counts = issueCountsByPriority(store, sessionId);
    return (Object.keys(counts) as FailOn[]).some((p) => RANK[p] >= RANK[failOn] && counts[p] > 0);
}

function summaryLines(store: Store, sessionId: number): string[] {
    const session = store.sessions.get(sessionId)!;
    const row = store.db
        .prepare(
            `SELECT COUNT(*) AS pages,
                COALESCE(SUM(status_code BETWEEN 200 AND 299), 0) AS s2, COALESCE(SUM(status_code BETWEEN 300 AND 399), 0) AS s3,
                COALESCE(SUM(status_code BETWEEN 400 AND 499), 0) AS s4, COALESCE(SUM(status_code >= 500), 0) AS s5,
                COALESCE(SUM(status_code IS NULL AND fetch_status = 'network-error'), 0) AS none
             FROM pages WHERE session_id = ?`,
        )
        .get(sessionId) as Record<string, number>;
    const issues = issueCountsByPriority(store, sessionId);
    const n = (v: number | undefined) => (v ?? 0).toLocaleString('en-US');
    // Page requests a finished crawl left queued: Max Pages stopped it (images never count against it).
    const { left } = store.db
        .prepare("SELECT COUNT(*) AS left FROM queue WHERE session_id = ? AND state != 'handled' AND is_resource = 0")
        .get(sessionId) as { left: number };
    return [
        `Session ${sessionId} ${session.status}: ${n(row['pages'])} page${row['pages'] === 1 ? '' : 's'}`,
        `Status: 2xx ${n(row['s2'])} · 3xx ${n(row['s3'])} · 4xx ${n(row['s4'])} · 5xx ${n(row['s5'])} · no response ${n(row['none'])}`,
        `Issues: high ${n(issues.high)} · medium ${n(issues.medium)} · low ${n(issues.low)}`,
        ...(session.status === 'finished' && left > 0
            ? [`Not crawled: ${n(left)} queued URL${left === 1 ? '' : 's'} (Max Pages reached; continue with --resume ${sessionId} --max-pages <more>)`]
            : []),
    ];
}

/** The export file names' domain: the start URL's host (as the interface names them). */
function exportDomain(store: Store, sessionId: number): string {
    return store.sessions.get(sessionId)?.startUrl ?? 'crawl';
}

/** Run the job; resolves with the process exit code. */
export async function runHeadless(job: HeadlessJob): Promise<number> {
    const { store, sessionId } = job;
    if (job.mode !== 'export-only') {
        const code = await crawl(job);
        if (code !== EXIT_OK) return code;
    }
    try {
        for (const line of summaryLines(store, sessionId)) job.stdout(line);
        for (const choice of job.exports) {
            for (const path of exportChoice(store, sessionId, choice, exportDomain(store, sessionId), job.outputDir)) {
                job.stdout(`Exported ${path}`);
            }
        }
    } catch (err) {
        job.stderr(`error: ${err instanceof Error ? err.message : String(err)}`);
        return EXIT_ERROR;
    }
    return job.failOn !== null && failOnMatched(store, sessionId, job.failOn) ? EXIT_FAIL_ON : EXIT_OK;
}

async function crawl(job: HeadlessJob): Promise<number> {
    const { store, sessionId } = job;
    let latest: CrawlStats | null = null;
    let failed: Error | null = null;
    const engine = new CrawlEngine(store, sessionId, {
        onPagesWritten: () => {},
        onStatsUpdate: (s) => {
            latest = s;
        },
        onCrawlComplete: (s) => {
            latest = s;
        },
        onCrawlError: (err) => {
            failed ??= err;
        },
        onLogMessage: (level, message) => {
            const l = level.toLowerCase();
            if (l === 'warning' || l === 'error') job.stderr(`${l}: ${message}`);
        },
    }, job.engineTuning);

    const startedAt = Date.now();
    const timer = setInterval(() => {
        // Zeros until the engine's first (throttled) stats update.
        const s = latest as CrawlStats | null;
        const pages = s?.pagesCrawled ?? 0;
        const seconds = Math.max(1, (Date.now() - startedAt - (s?.pausedDurationMs ?? 0)) / 1000);
        job.stderr(formatProgress({ pages, queued: s?.pagesInQueue ?? 0, errors: s?.errors ?? 0, perSecond: pages / seconds }));
    }, job.progressIntervalMs ?? 5_000);
    const onAbort = () => engine.abort();
    job.signal.addEventListener('abort', onAbort, { once: true });
    try {
        if (job.signal.aborted) return interrupted(job);
        await engine.start(job.mode === 'new' ? 'new' : 'resume');
    } catch (err) {
        job.stderr(`error: ${err instanceof Error ? err.message : String(err)}`);
        return EXIT_ERROR;
    } finally {
        clearInterval(timer);
        job.signal.removeEventListener('abort', onAbort);
    }
    if (job.signal.aborted) return interrupted(job);
    const status = store.sessions.get(sessionId)?.status;
    if (status !== 'finished') {
        const reason = (failed as Error | null)?.message ?? `the crawl ended ${status ?? 'without a session'}`;
        job.stderr(`error: ${reason}`);
        return EXIT_ERROR;
    }
    return EXIT_OK;
}

function interrupted(job: HeadlessJob): number {
    job.stderr(`Stopped: resume with --resume ${job.sessionId}`);
    return EXIT_INTERRUPTED;
}
