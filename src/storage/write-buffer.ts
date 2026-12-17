import type { DatabaseSync } from 'node:sqlite';

export interface WriteBufferOptions {
    flushMs?: number;
    maxOps?: number;
    /** Called when a timer-driven flush fails; defaults to rethrowing (uncaught). */
    onError?: (err: unknown) => void;
    /** Called after a batch is rolled back (e.g. to invalidate caches holding uncommitted ids). */
    onRollback?: () => void;
}

/**
 * Batches write operations and runs them in a single `BEGIN IMMEDIATE ... COMMIT`.
 *
 * Rules: flush() must not be called while a transaction is already open on the connection, and
 * queued ops must not call methods that open their own transaction (e.g. SessionRepo.acquireLock,
 * PageRepo.clearSession, SqliteRequestManager.addRequestsInTransaction). If an op throws, the whole batch is rolled back, discarded, and the error rethrown.
 */
export class WriteBuffer {
    private ops: Array<() => void> = [];
    private timer: NodeJS.Timeout | undefined;
    private readonly flushMs: number;
    private readonly maxOps: number;
    private readonly onErrorOpt?: (err: unknown) => void;
    private readonly rollbackListeners = new Set<() => void>();
    private readonly flushListeners = new Set<(written: number) => void>();
    private readonly errorListeners = new Set<(err: unknown) => void>();

    constructor(
        private readonly db: DatabaseSync,
        opts: WriteBufferOptions = {},
    ) {
        this.flushMs = opts.flushMs ?? 250;
        this.maxOps = opts.maxOps ?? 500;
        this.onErrorOpt = opts.onError;
        if (opts.onRollback) this.rollbackListeners.add(opts.onRollback);
    }

    get pending(): number {
        return this.ops.length;
    }

    enqueue(op: () => void): void {
        this.ops.push(op);
        if (this.ops.length >= this.maxOps) this.flush();
    }

    /** Drop every queued op without running it (e.g. after the session's lock was lost). */
    discard(): void {
        this.ops = [];
    }

    flush(): void {
        if (this.ops.length === 0) return;
        if (this.db.isTransaction) {
            throw new Error('WriteBuffer.flush() called while a transaction is already open');
        }
        // BEGIN first: if it fails (e.g. SQLITE_BUSY) the batch stays queued for a retry.
        this.db.exec('BEGIN IMMEDIATE');
        const batch = this.ops;
        this.ops = [];
        try {
            for (const op of batch) op();
            this.db.exec('COMMIT');
        } catch (e) {
            if (this.db.isTransaction) this.db.exec('ROLLBACK');
            for (const listener of [...this.rollbackListeners]) listener();
            throw e;
        }
        for (const listener of [...this.flushListeners]) listener(batch.length);
    }

    /**
     * Register a listener called after each committed batch with its op count. Listeners run after
     * COMMIT, outside the transaction. Returns a function that unregisters it.
     */
    onFlush(listener: (written: number) => void): () => void {
        this.flushListeners.add(listener);
        return () => {
            this.flushListeners.delete(listener);
        };
    }

    /**
     * Register a listener for timer-driven flush failures. While any is registered, those errors go to
     * the listeners (and the `onError` option, if set) instead of being rethrown. Returns an unsubscribe.
     */
    onError(listener: (err: unknown) => void): () => void {
        this.errorListeners.add(listener);
        return () => {
            this.errorListeners.delete(listener);
        };
    }

    /**
     * Register a listener called after a batch is rolled back (in addition to the `onRollback` option).
     * Returns a function that unregisters it.
     */
    onRollback(listener: () => void): () => void {
        this.rollbackListeners.add(listener);
        return () => {
            this.rollbackListeners.delete(listener);
        };
    }

    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => {
            try {
                this.flush();
            } catch (e) {
                if (!this.onErrorOpt && this.errorListeners.size === 0) throw e;
                this.onErrorOpt?.(e);
                for (const listener of [...this.errorListeners]) listener(e);
            }
        }, this.flushMs);
        this.timer.unref();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }
}
