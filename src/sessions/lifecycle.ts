/**
 * Session lifecycle operations used by the CLI before the TUI renders: create, resume, restart.
 *
 * Lock ownership: `prepareResume` / `prepareRestart` take the session lock (refusing a session that a
 * live process holds) before they change anything, so a second terminal is turned away up front.
 * `CrawlEngine.start()` then re-acquires it — allowed, because it is the same pid — and from that point
 * the engine owns the lock: it heartbeats it and releases it when the crawl finishes, stops or aborts.
 * If the engine is never started after a successful prepare, the caller must call
 * `store.sessions.releaseLock(id)` (a lock left by an exited process is reconciled as stale anyway).
 */
import { createRequire } from 'node:module';
import { SqliteRequestManager } from '../crawler/request-manager.js';
import { seedBatches } from '../crawler/seeds.js';
import type { CrawlOptions } from '../crawler/types.js';
import { APP_VERSION } from '../constants.js';
import { removeSessionScreenshots } from '../storage/paths.js';
import type { SessionRecord } from '../storage/sessions.js';
import type { Store } from '../storage/store.js';

/** The installed crawlee's version, recorded on new sessions. */
export const CRAWLEE_VERSION = (createRequire(import.meta.url)('crawlee/package.json') as { version: string }).version;

/** The only options that may change when a session is resumed; scope options stay locked. */
export type RuntimeOverrides = Partial<Pick<CrawlOptions, 'maxPages' | 'maxConcurrency' | 'requestDelayMs' | 'auth'>>;

const RUNTIME_KEYS = ['maxPages', 'maxConcurrency', 'requestDelayMs', 'auth'] as const;

export class SessionNotFoundError extends Error {
    constructor(readonly sessionId: number) {
        super(`Session ${sessionId} not found`);
        this.name = 'SessionNotFoundError';
    }
}

function applyOverrides(base: CrawlOptions, overrides: RuntimeOverrides): CrawlOptions {
    const options: CrawlOptions = { ...base };
    for (const key of RUNTIME_KEYS) {
        if (overrides[key] !== undefined) Object.assign(options, { [key]: overrides[key] });
    }
    return options;
}

function requireSession(store: Store, id: number): SessionRecord {
    const s = store.sessions.get(id);
    if (!s) throw new SessionNotFoundError(id);
    return s;
}

/** Create a new `running` session. Called when a crawl starts, not when the app opens. */
export function createSession(store: Store, startUrl: string, options: CrawlOptions): SessionRecord {
    return store.sessions.create({ startUrl, options, appVersion: APP_VERSION, crawleeVersion: CRAWLEE_VERSION });
}

/** URLs written per statement batch when a list session is created. */
const LIST_WRITE_BATCH = 5_000;

/**
 * Create a new `running` list-mode session: its start URL is the list's first URL, and the list is stored
 * (in one transaction) so a restart crawls the same URLs. Throws on an empty list.
 */
export function createListSession(store: Store, urls: readonly string[], source: string, options: CrawlOptions): SessionRecord {
    if (urls.length === 0) throw new Error(`The list ${source} has no URLs to crawl`);
    const { db } = store;
    db.exec('BEGIN IMMEDIATE');
    try {
        const session = createSession(store, urls[0]!, options);
        store.sessions.update(session.id, { mode: 'list', listSource: source });
        for (let i = 0; i < urls.length; i += LIST_WRITE_BATCH) store.lists.add(session.id, urls.slice(i, i + LIST_WRITE_BATCH), i);
        db.exec('COMMIT');
        return store.sessions.get(session.id)!;
    } catch (err) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw err;
    }
}

/**
 * Take the lock on a session to continue it: apply the runtime overrides (only max pages, concurrency,
 * request delay and credentials; anything else is ignored), put in-progress queue rows back to pending and mark it
 * `running`. Throws SessionLockedError if another live process holds a fresh lock.
 */
export function prepareResume(store: Store, id: number, overrides: RuntimeOverrides = {}): SessionRecord {
    const session = requireSession(store, id);
    store.sessions.acquireLock(id);

    const options = applyOverrides(session.options, overrides);

    const rm = new SqliteRequestManager(store, id);
    try {
        rm.resetInProgress();
        store.sessions.update(id, { options, status: 'running' });
    } catch (err) {
        releaseQuietly(store, id);
        throw err;
    } finally {
        rm.dispose();
    }
    return requireSession(store, id);
}

/** Give back a lock taken by a prepare that failed; the session isn't being crawled. */
function releaseQuietly(store: Store, id: number): void {
    try {
        store.sessions.releaseLock(id);
    } catch {
        // A lock left by this process is reconciled as stale once it exits.
    }
}

/**
 * Take the lock on a session to crawl it again from scratch under the same id: delete its pages,
 * links, urls and queue, re-seed the start URL (as the start of a redirect chain, like a new crawl) and
 * reset its stats and timestamps. The start URL, scope setting and any stored scope host are kept: a session's
 * hosts are fixed when it is created, and only runtime values may change.
 * Runtime overrides apply as for `prepareResume`.
 * The screenshot folder is removed after the commit; if that fails the restart still succeeds and the
 * failure is passed to `onWarning` for the caller to show.
 * Throws SessionLockedError (before deleting anything) if another live process holds a fresh lock.
 */
export function prepareRestart(
    store: Store,
    id: number,
    overrides: RuntimeOverrides = {},
    onWarning?: (message: string) => void,
): SessionRecord {
    const session = requireSession(store, id);
    store.sessions.acquireLock(id);

    // Clear, re-seed and reset in one transaction: a failure anywhere leaves the session as it was.
    // Nothing here opens a transaction of its own, and no write-buffer flush runs in between.
    const rm = new SqliteRequestManager(store, id);
    const db = store.db;
    try {
        db.exec('BEGIN IMMEDIATE');
        try {
            store.pages.clearSessionInTransaction(id);
            // Seeded as CrawlEngine.start('new') seeds it: the restart runs in 'resume' mode.
            for (const batch of seedBatches(store, session)) rm.addRequestsInTransaction(batch);
            store.sessions.update(id, {
                options: applyOverrides(session.options, overrides),
                status: 'running',
                startedAt: Date.now(),
                endedAt: null,
                stats: null,
                pausedDurationMs: 0,
                analysisStatus: null,
                analysisCompletedAt: null,
            });
            db.exec('COMMIT');
            const warning = removeSessionScreenshots(store.path, id);
            if (warning) onWarning?.(warning);
        } catch (err) {
            if (db.isTransaction) db.exec('ROLLBACK');
            throw err;
        } finally {
            store.urls.clearCache();
        }
    } catch (err) {
        releaseQuietly(store, id);
        throw err;
    } finally {
        rm.dispose();
    }
    return requireSession(store, id);
}

/**
 * A crawl failed to start (e.g. `CrawlEngine.start()` lost the lock race): make sure the session row
 * isn't left `running` — mark it `stopped` and release the lock, unless another process owns it.
 * Returns the failure as an Error for reporting.
 */
export function recoverFailedStart(store: Store, id: number, failure: unknown): Error {
    try {
        store.sessions.stopIfUnowned(id);
    } catch {
        // Best effort: a session this process left running is reconciled as interrupted later.
    }
    return failure instanceof Error ? failure : new Error(String(failure));
}

/** Queue rows still to crawl (pending or in-progress) for one session. */
export function countPending(store: Store, id: number): number {
    return (
        store.db
            .prepare("SELECT COUNT(*) AS n FROM queue WHERE session_id = ? AND state IN ('pending', 'in-progress')")
            .get(id) as { n: number }
    ).n;
}

/** Whether the session's queue has anything left to crawl. */
export function hasPendingWork(store: Store, id: number): boolean {
    return (
        store.db
            .prepare("SELECT 1 FROM queue WHERE session_id = ? AND state IN ('pending', 'in-progress') LIMIT 1")
            .get(id) !== undefined
    );
}

/** Per-session page row counts and pending queue counts, for the session list. */
export function sessionCounts(store: Store): { pages: Map<number, number>; queued: Map<number, number> } {
    const pages = new Map<number, number>();
    for (const r of store.db.prepare('SELECT session_id AS id, COUNT(*) AS n FROM pages GROUP BY session_id').all() as {
        id: number;
        n: number;
    }[]) {
        pages.set(r.id, r.n);
    }
    const queued = new Map<number, number>();
    for (const r of store.db
        .prepare(
            "SELECT session_id AS id, COUNT(*) AS n FROM queue WHERE state IN ('pending', 'in-progress') GROUP BY session_id",
        )
        .all() as { id: number; n: number }[]) {
        queued.set(r.id, r.n);
    }
    return { pages, queued };
}
