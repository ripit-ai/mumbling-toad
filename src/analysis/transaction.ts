import { SessionLockedError } from '../storage/sessions.js';
import type { Store } from '../storage/store.js';

/** Yield to the event loop (between read batches), so the TUI keeps rendering and reading input. */
export function yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

/** Throw SessionLockedError when another live process holds the session's lock. */
export function assertUnlocked(store: Store, sessionId: number): void {
    const session = store.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    const owner = store.sessions.lockedBy(session);
    if (owner !== null) throw new SessionLockedError(sessionId, owner);
}

/**
 * Run an analysis's writes in one `BEGIN IMMEDIATE … COMMIT`, re-checking under the write lock that no
 * other process took the session over meanwhile. `fn` is synchronous, so no buffer flush can interleave.
 */
export function analysisTransaction(store: Store, sessionId: number, fn: () => void): void {
    store.db.exec('BEGIN IMMEDIATE');
    try {
        assertUnlocked(store, sessionId);
        fn();
        store.db.exec('COMMIT');
    } catch (e) {
        if (store.db.isTransaction) store.db.exec('ROLLBACK');
        throw e;
    }
}
