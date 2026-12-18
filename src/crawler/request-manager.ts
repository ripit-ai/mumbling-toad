import type { SQLInputValue, StatementSync } from 'node:sqlite';
import {
    Request,
    type AddRequestsBatchedOptions,
    type AddRequestsBatchedResult,
    type IRequestManager,
    type PacingSignal,
    type RequestQueueOperationInfo,
    type RequestQueueOperationOptions,
    type RequestSourceStatus,
    type RequestsLike,
    type Source,
} from 'crawlee';
import type { Store } from '../storage/store.js';
import { canonicalizeUrl } from '../utils.js';

type ProcessedRequest = AddRequestsBatchedResult['addedRequests'][number];
type Row = Record<string, SQLInputValue>;

const DEFAULT_BATCH_SIZE = 1000;

/**
 * crawlee request manager backed by the `queue` table of a session, so the crawl frontier survives
 * a crash and can be resumed from the same database file.
 *
 * - Adds and reclaims write directly (one transaction per batch) so `fetchNextRequest` sees them at once.
 * - Handled marks go through the store's write buffer, so they commit in the same transaction as the
 *   page rows the request handler buffered. A crash loses both together; on resume the request is
 *   still `in-progress`, `resetInProgress()` makes it `pending` again, and it is crawled again.
 * - Requests are keyed by `canonicalizeUrl(url)` unless the source carries an explicit `uniqueKey`.
 * - `maxFetches` is this run's fetch budget (crawlee's `maxRequestsPerCrawl` would drop over-budget links
 *   before they reach the queue). Once that many distinct requests have been served, only retries of
 *   requests already served in this run are served; adds are still persisted, so a later run can go on.
 */
/**
 * Order keys of deferred requests (URLs only a sitemap listed so far): after every normal request, so links
 * are crawled first and a page a link reaches gets its link depth. Ids stay far below 2^50.
 */
export const DEFERRED_ORDER_BASE = 2 ** 50;

/** A request queued from a sitemap (see DEFERRED_ORDER_BASE). */
function isDeferred(request: { userData?: Record<string, unknown> }): boolean {
    return request.userData?.['sitemap'] === true;
}

/** The earlier of two queue rows in (order_key, id) order; either may be missing. */
function earliest(a: Row | undefined, b: Row | undefined): Row | undefined {
    if (!a || !b) return a ?? b;
    const ak = Number(a['order_key']);
    const bk = Number(b['order_key']);
    if (ak !== bk) return ak < bk ? a : b;
    return Number(a['id']) < Number(b['id']) ? a : b;
}

export class SqliteRequestManager implements IRequestManager {
    private lockSecs: number;
    private readonly maxFetches: number;
    /** Distinct ids served by fetchNextRequest in this run (counts against `maxFetches`). */
    private readonly fetchedThisRun = new Set<number>();
    /** Ids served in this run and not yet marked handled (in progress or reclaimed for a retry). */
    private readonly openThisRun = new Set<number>();
    /** Ids whose handled mark is queued in the write buffer but not yet committed. */
    private readonly bufferedHandled = new Set<number>();
    /** Lowest order_key in use (≤ 0); loaded once, then maintained in memory (this process owns the session). */
    private minOrder: number | undefined;
    private readonly offRollback: () => void;
    private readonly offFlush: () => void;
    /**
     * Committed queue counts: loaded on first use (once per run), then maintained in memory from adds,
     * committed handled marks and purges, since this process owns the session. Avoids COUNT(*) per tick.
     */
    private counts: { total: number; handled: number } | undefined;
    /** Rows turned 'handled' by ops of the buffer batch being flushed; committed by the flush listener. */
    private uncommittedHandled = 0;
    /** Set by dispose(): afterwards nothing is served or written (in-flight crawlee calls become no-ops). */
    private disposed = false;
    /** Set by hold(): nothing is served, and the source reads as `waiting` rather than finished. */
    private held = false;
    /** Holds from holdOpen not yet released: while any is open, an empty queue is waiting, not finished. */
    private openProducers = 0;
    private readonly stmts: {
        maxId: StatementSync;
        minOrder: StatementSync;
        insert: StatementSync;
        byKey: StatementSync;
        promote: StatementSync;
        nextPending: StatementSync;
        nextExpired: StatementSync;
        nextPendingResource: StatementSync;
        nextExpiredResource: StatementSync;
        lock: StatementSync;
        markHandled: StatementSync;
        reclaim: StatementSync;
        extend: StatementSync;
        countAll: StatementSync;
        countHandled: StatementSync;
        minLock: StatementSync;
        resetInProgress: StatementSync;
        purge: StatementSync;
        fetchableById: StatementSync;
        pagesInFlight: StatementSync;
    };

    constructor(
        private readonly store: Store,
        private readonly sessionId: number,
        opts: { lockSecs?: number; maxFetches?: number } = {},
    ) {
        this.lockSecs = opts.lockSecs ?? 60;
        this.maxFetches = opts.maxFetches ?? Infinity;
        const db = store.db;
        this.stmts = {
            maxId: db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM queue WHERE session_id = ?'),
            minOrder: db.prepare('SELECT MIN(0, COALESCE(MIN(order_key), 0)) AS n FROM queue WHERE session_id = ?'),
            insert: db.prepare(
                `INSERT OR IGNORE INTO queue (session_id, id, unique_key, url, request_json, state, order_key, is_resource)
                 VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
            ),
            byKey: db.prepare('SELECT id, state, order_key FROM queue WHERE session_id = ? AND unique_key = ?'),
            promote: db.prepare(
                `UPDATE queue SET order_key = ?, request_json = ? WHERE session_id = ? AND id = ? AND state = 'pending'`,
            ),
            // Two queries rather than one OR so both walk the (session_id, state, order_key, id) index.
            nextPending: db.prepare(
                `SELECT id, order_key, request_json, is_resource FROM queue
                 WHERE session_id = ? AND state = 'pending'
                 ORDER BY order_key, id LIMIT ?`,
            ),
            nextExpired: db.prepare(
                `SELECT id, order_key, request_json, is_resource FROM queue
                 WHERE session_id = ? AND state = 'in-progress' AND locked_until < ?
                 ORDER BY order_key, id LIMIT ?`,
            ),
            // The same over resource rows only (the partial index), for once the page budget is spent.
            nextPendingResource: db.prepare(
                `SELECT id, order_key, request_json, is_resource FROM queue
                 WHERE session_id = ? AND state = 'pending' AND is_resource = 1
                 ORDER BY order_key, id LIMIT ?`,
            ),
            nextExpiredResource: db.prepare(
                `SELECT id, order_key, request_json, is_resource FROM queue
                 WHERE session_id = ? AND state = 'in-progress' AND locked_until < ? AND is_resource = 1
                 ORDER BY order_key, id LIMIT ?`,
            ),
            lock: db.prepare(
                "UPDATE queue SET state = 'in-progress', locked_until = ? WHERE session_id = ? AND id = ?",
            ),
            markHandled: db.prepare(
                `UPDATE queue SET state = 'handled', handled_at = ?, locked_until = NULL, request_json = ?
                 WHERE session_id = ? AND id = ? AND state != 'handled'`,
            ),
            reclaim: db.prepare(
                `UPDATE queue SET state = 'pending', locked_until = NULL, request_json = ?,
                    order_key = COALESCE(?, order_key)
                 WHERE session_id = ? AND id = ? AND state = 'in-progress'`,
            ),
            extend: db.prepare(
                `UPDATE queue SET locked_until = MAX(COALESCE(locked_until, 0), ?) + ?
                 WHERE session_id = ? AND id = ? AND state = 'in-progress'`,
            ),
            countAll: db.prepare('SELECT COUNT(*) AS n FROM queue WHERE session_id = ?'),
            countHandled: db.prepare("SELECT COUNT(*) AS n FROM queue WHERE session_id = ? AND state = 'handled'"),
            minLock: db.prepare(
                "SELECT MIN(locked_until) AS t FROM queue WHERE session_id = ? AND state = 'in-progress'",
            ),
            resetInProgress: db.prepare(
                "UPDATE queue SET state = 'pending', locked_until = NULL WHERE session_id = ? AND state = 'in-progress'",
            ),
            purge: db.prepare('DELETE FROM queue WHERE session_id = ?'),
            // Non-deferred page requests served and not yet handled (their links may still be coming).
            pagesInFlight: db.prepare(
                `SELECT id FROM queue
                 WHERE session_id = ? AND state = 'in-progress' AND order_key < ? AND is_resource = 0 AND locked_until >= ?
                 LIMIT ?`,
            ),
            fetchableById: db.prepare(
                `SELECT id, order_key, request_json, is_resource FROM queue
                 WHERE session_id = ? AND id = ?
                   AND (state = 'pending' OR (state = 'in-progress' AND locked_until < ?))`,
            ),
        };
        // A rolled-back buffer batch discards every queued op, including our handled marks: forget them so
        // the rows (still 'in-progress') are served again once their lock expires.
        this.offRollback = store.buffer.onRollback(() => {
            for (const id of this.bufferedHandled) if (this.fetchedThisRun.has(id)) this.openThisRun.add(id);
            this.bufferedHandled.clear();
            this.uncommittedHandled = 0;
        });
        this.offFlush = store.buffer.onFlush(() => {
            if (this.counts) this.counts.handled += this.uncommittedHandled;
            this.uncommittedHandled = 0;
        });
    }

    /** Unregister from the store's write buffer and stop serving or writing anything. */
    dispose(): void {
        this.disposed = true;
        this.offRollback();
        this.offFlush();
    }

    /**
     * Stop (true) or restart (false) serving requests. While held, `fetchNextRequest` returns null and
     * `checkReadiness` answers `waiting`, so crawlee neither dispatches nor finishes. This is the engine's
     * pause: it holds whether or not crawlee's run has started dispatching.
     */
    hold(held: boolean): void {
        this.held = held;
    }

    /**
     * Keep the crawl open while something may still add requests (sitemap discovery): while the returned
     * release function is uncalled, `checkReadiness` answers `waiting` instead of `finished`. Releasing twice
     * is harmless.
     */
    holdOpen(): () => void {
        this.openProducers++;
        let open = true;
        return () => {
            if (!open) return;
            open = false;
            this.openProducers--;
        };
    }

    /** EXPLAIN QUERY PLAN text of the fetch queries (one string per query), for tests. */
    explainFetchQueries(): string[] {
        return [this.stmts.nextPending, this.stmts.nextExpired].map((stmt) => {
            const sql = stmt.sourceSQL;
            const params = (sql.match(/\?/g) ?? []).map(() => 0);
            const rows = this.store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Row[];
            return rows.map((r) => String(r['detail'])).join('\n');
        });
    }

    private nextForefrontOrder(): number {
        if (this.minOrder === undefined) {
            this.minOrder = (this.stmts.minOrder.get(this.sessionId) as { n: number }).n;
        }
        this.minOrder -= 1;
        return this.minOrder;
    }

    /** The first fetchable row in (order_key, id) order, skipping rows with a buffered handled mark. */
    private nextFetchable(now: number, resourcesOnly = false): Row | undefined {
        const limit = this.bufferedHandled.size + 1;
        const usable = (rows: Row[]) => rows.find((r) => !this.bufferedHandled.has(Number(r['id'])));
        const [pendingStmt, expiredStmt] = resourcesOnly
            ? [this.stmts.nextPendingResource, this.stmts.nextExpiredResource]
            : [this.stmts.nextPending, this.stmts.nextExpired];
        const pending = usable(pendingStmt.all(this.sessionId, limit) as Row[]);
        const expired = usable(expiredStmt.all(this.sessionId, now, limit) as Row[]);
        return earliest(pending, expired);
    }

    /**
     * Like nextFetchable, but once the fetch budget is used only rows already served in this run, and
     * resources (which never count against it), qualify.
     */
    private nextWithinBudget(now: number): Row | undefined {
        const next = this.nextWithinBudgetAny(now);
        // A sitemap-only URL waits while a page that may still add links is in flight, so the link
        // frontier, and the depth it gives, comes first; checkReadiness then answers `waiting`.
        if (next && Number(next['order_key']) >= DEFERRED_ORDER_BASE && this.pageInFlight(now)) return undefined;
        return next;
    }

    private pageInFlight(now: number): boolean {
        const rows = this.stmts.pagesInFlight.all(this.sessionId, DEFERRED_ORDER_BASE, now, this.bufferedHandled.size + 1) as Row[];
        return rows.some((r) => !this.bufferedHandled.has(Number(r['id'])));
    }

    private nextWithinBudgetAny(now: number): Row | undefined {
        if (this.fetchedThisRun.size < this.maxFetches) return this.nextFetchable(now);
        let best = this.nextFetchable(now, true);
        for (const id of this.openThisRun) {
            if (this.bufferedHandled.has(id)) continue;
            best = earliest(best, this.stmts.fetchableById.get(this.sessionId, id, now) as Row | undefined);
        }
        return best;
    }

    /** Move every `in-progress` row back to `pending` (used on resume). Returns the number of rows reset. */
    resetInProgress(): number {
        return Number(this.stmts.resetInProgress.run(this.sessionId).changes);
    }

    // --- adding -------------------------------------------------------------------------------

    async addRequest(requestLike: Source, options: RequestQueueOperationOptions = {}): Promise<RequestQueueOperationInfo> {
        const forefront = options.forefront ?? false;
        const [info] = this.insertBatch([requestLike], forefront);
        return { ...info!, forefront };
    }

    async addRequestsBatched(
        requests: RequestsLike,
        options: AddRequestsBatchedOptions = {},
    ): Promise<AddRequestsBatchedResult> {
        const forefront = options.forefront ?? false;
        const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
        const { maxNewRequests } = options;
        const reportsOverLimit = maxNewRequests !== undefined && (options.waitForAllRequestsToBeAdded ?? false);
        let budget = maxNewRequests ?? Infinity;

        const addedRequests: ProcessedRequest[] = [];
        const requestsOverLimit: Source[] = [];
        let chunk: Source[] = [];
        const addChunk = () => {
            if (chunk.length === 0) return;
            const processed = this.insertBatch(chunk, forefront);
            budget -= processed.filter((p) => !p.wasAlreadyPresent).length;
            addedRequests.push(...processed);
            chunk = [];
        };

        for await (const item of requests) {
            const source: Source = typeof item === 'string' ? { url: item } : item;
            if (budget <= 0) {
                if (!reportsOverLimit) break;
                requestsOverLimit.push(source);
                continue;
            }
            chunk.push(source);
            // A chunk never exceeds the remaining budget, so the budget cannot be overshot.
            if (chunk.length >= Math.min(batchSize, budget)) addChunk();
        }
        addChunk();

        // Everything is written synchronously before returning; there is no background remainder.
        const result: AddRequestsBatchedResult = {
            addedRequests,
            waitForAllRequestsToBeAdded: Promise.resolve([]),
        };
        if (reportsOverLimit) result.requestsOverLimit = requestsOverLimit;
        return result;
    }

    /**
     * Synchronously add requests inside a transaction the caller has open (it never BEGINs or COMMITs),
     * so seeding can share one transaction with other writes. Not for use from a write-buffer op.
     */
    addRequestsInTransaction(sources: Source[]): ProcessedRequest[] {
        if (this.disposed) throw new Error('The request manager has been disposed');
        if (!this.store.db.isTransaction) throw new Error('addRequestsInTransaction needs an open transaction');
        // The caller may still roll back: reload the counts from the table when next needed.
        this.counts = undefined;
        return this.insertRows(sources.map((s) => this.toRequest(s)), false).results;
    }

    /** Inserts a batch in a single transaction (INSERT OR IGNORE by unique key). */
    private insertBatch(sources: Source[], forefront: boolean): ProcessedRequest[] {
        if (this.disposed) throw new Error('The request manager has been disposed');
        const requests = sources.map((s) => this.toRequest(s));
        const db = this.store.db;
        let out: { results: ProcessedRequest[]; inserted: number };
        db.exec('BEGIN IMMEDIATE');
        try {
            out = this.insertRows(requests, forefront);
            db.exec('COMMIT');
        } catch (err) {
            if (db.isTransaction) db.exec('ROLLBACK');
            throw err;
        }
        if (this.counts) this.counts.total += out.inserted;
        return out.results;
    }

    /** The inserts of a batch; the caller holds the transaction. */
    private insertRows(requests: Request[], forefront: boolean): { results: ProcessedRequest[]; inserted: number } {
        const results: ProcessedRequest[] = [];
        let inserted = 0;
        let nextId = (this.stmts.maxId.get(this.sessionId) as { n: number }).n + 1;
        for (const request of requests) {
            const id = nextId;
            const deferred = isDeferred(request);
            const order = forefront ? this.nextForefrontOrder() : deferred ? DEFERRED_ORDER_BASE + id : id;
            request.id = String(id);
            const { changes } = this.stmts.insert.run(
                this.sessionId,
                id,
                request.uniqueKey,
                request.url,
                JSON.stringify(request),
                order,
                request.userData?.['image'] === true ? 1 : 0,
            );
            if (Number(changes) > 0) {
                nextId++;
                inserted++;
                results.push({
                    uniqueKey: request.uniqueKey,
                    requestId: request.id,
                    wasAlreadyPresent: false,
                    wasAlreadyHandled: false,
                });
            } else {
                const row = this.stmts.byKey.get(this.sessionId, request.uniqueKey) as Row;
                request.id = String(row['id']);
                // A link reaching a URL only a sitemap queued so far: serve it in link order, at the link's depth.
                // It joins the back of the frontier (a key past every row id), not its old discovery-time id.
                if (!deferred && row['state'] === 'pending' && Number(row['order_key']) >= DEFERRED_ORDER_BASE) {
                    const rowId = Number(row['id']);
                    this.stmts.promote.run(forefront ? this.nextForefrontOrder() : nextId++, JSON.stringify(request), this.sessionId, rowId);
                }
                results.push({
                    uniqueKey: request.uniqueKey,
                    requestId: request.id,
                    wasAlreadyPresent: true,
                    wasAlreadyHandled:
                        row['state'] === 'handled' || this.bufferedHandled.has(Number(row['id'])),
                });
            }
        }
        return { results, inserted };
    }

    /** Normalizes a source to a Request whose uniqueKey is canonicalizeUrl(url) unless explicitly set. */
    private toRequest(source: Source): Request {
        if ('requestsFromUrl' in source && source.requestsFromUrl !== undefined) {
            throw new Error('SqliteRequestManager does not support requestsFromUrl sources');
        }
        if (source instanceof Request) {
            // A Request always has a uniqueKey; treat it as explicit only if it differs from the one
            // crawlee would have generated from the URL.
            const generated = Request.computeUniqueKey({
                url: source.url,
                method: source.method,
                payload: source.payload,
            });
            if (source.uniqueKey === generated) source.uniqueKey = canonicalizeUrl(source.url);
            return source;
        }
        const { url } = source;
        if (url === undefined) throw new Error('Request source has no url');
        return new Request({ ...source, url, uniqueKey: source.uniqueKey ?? canonicalizeUrl(url) });
    }

    // --- consuming ----------------------------------------------------------------------------

    async fetchNextRequest<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<Request<T> | null> {
        if (this.disposed || this.held) return null;
        const now = Date.now();
        // Rows with a buffered handled mark are still 'in-progress' in the table; skip them.
        const row = this.nextWithinBudget(now);
        if (!row) return null;
        const id = Number(row['id']);
        // Resources (images) are served whatever the budget, so they neither use nor need a slot.
        if (row['is_resource'] !== 1) {
            this.fetchedThisRun.add(id);
            this.openThisRun.add(id);
        }
        this.stmts.lock.run(now + this.lockSecs * 1000, this.sessionId, id);
        const request = Request.fromSchema(JSON.parse(row['request_json'] as string)) as Request<T>;
        request.id = String(id);
        return request;
    }

    /**
     * Give back the fetch-budget slot of a request served in this run but never fetched (skipped by
     * robots.txt before navigation). Only robots-blocked rows are exempt from max pages.
     */
    releaseFetch(requestId: string): void {
        this.fetchedThisRun.delete(Number(requestId));
    }

    async markRequestAsHandled(request: Request): Promise<RequestQueueOperationInfo | null> {
        if (this.disposed) return null;
        const id = this.idOf(request);
        if (id === undefined) return null;
        const handledAt = request.handledAt ?? new Date().toISOString();
        request.handledAt = handledAt;
        const json = JSON.stringify(request);
        const handledAtMs = Date.parse(handledAt) || Date.now();
        this.bufferedHandled.add(id);
        this.openThisRun.delete(id);
        this.store.buffer.enqueue(() => {
            const { changes } = this.stmts.markHandled.run(handledAtMs, json, this.sessionId, id);
            if (Number(changes) > 0) this.uncommittedHandled++;
            // If the batch later rolls back, the row stays 'in-progress' and is re-served once its lock expires.
            this.bufferedHandled.delete(id);
        });
        return {
            uniqueKey: request.uniqueKey,
            requestId: String(id),
            wasAlreadyPresent: true,
            wasAlreadyHandled: false,
            forefront: false,
        };
    }

    async reclaimRequest(
        request: Request,
        options: RequestQueueOperationOptions = {},
    ): Promise<RequestQueueOperationInfo | null> {
        if (this.disposed) return null;
        const id = this.idOf(request);
        if (id === undefined) return null;
        const forefront = options.forefront ?? false;
        const db = this.store.db;
        db.exec('BEGIN IMMEDIATE');
        let changes: number;
        try {
            const order = forefront ? this.nextForefrontOrder() : null;
            changes = Number(this.stmts.reclaim.run(JSON.stringify(request), order, this.sessionId, id).changes);
            db.exec('COMMIT');
        } catch (err) {
            if (db.isTransaction) db.exec('ROLLBACK');
            throw err;
        }
        if (changes === 0) return null;
        return {
            uniqueKey: request.uniqueKey,
            requestId: String(id),
            wasAlreadyPresent: true,
            wasAlreadyHandled: false,
            forefront,
        };
    }

    async *[Symbol.asyncIterator](): AsyncGenerator<Request> {
        while (true) {
            const request = await this.fetchNextRequest();
            if (!request) break;
            yield request;
        }
    }

    // --- status -------------------------------------------------------------------------------

    private loadedCounts(): { total: number; handled: number } {
        this.counts ??= {
            total: (this.stmts.countAll.get(this.sessionId) as { n: number }).n,
            handled: (this.stmts.countHandled.get(this.sessionId) as { n: number }).n,
        };
        return this.counts;
    }

    /** Rows in the session's queue (synchronous; from memory after the first call). */
    totalCount(): number {
        return this.loadedCounts().total;
    }

    /** Handled rows, including handled marks still waiting in the write buffer. */
    handledCount(): number {
        return this.loadedCounts().handled + this.bufferedHandled.size;
    }

    pendingCount(): number {
        return this.totalCount() - this.handledCount();
    }

    async getTotalCount(): Promise<number> {
        return this.totalCount();
    }

    /** Handled rows, including handled marks still waiting in the write buffer. */
    async getHandledCount(): Promise<number> {
        return this.handledCount();
    }

    async getPendingCount(): Promise<number> {
        return this.pendingCount();
    }

    async checkReadiness(): Promise<RequestSourceStatus> {
        if (this.disposed) return { status: 'finished' };
        // No readyAt: crawlee polls until hold(false).
        if (this.held) return { status: 'waiting' };
        if (this.hasFetchable()) return { status: 'ready' };
        // The answer now depends on handled marks, so commit the buffered ones first.
        this.store.buffer.flush();
        if (this.hasFetchable()) return { status: 'ready' };
        const { t } = this.stmts.minLock.get(this.sessionId) as { t: number | null };
        if (t !== null) return { status: 'waiting', readyAt: t };
        // No readyAt: crawlee polls until the producer adds requests or releases its hold.
        if (this.openProducers > 0) return { status: 'waiting' };
        return { status: 'finished' };
    }

    private hasFetchable(): boolean {
        return this.nextWithinBudget(Date.now()) !== undefined;
    }

    /** Pacing is not supported; crawlee builds its own throttling wrapper when it needs one. */
    recordPacingSignal(signal: PacingSignal): boolean {
        void signal;
        return false;
    }

    // --- optional members ---------------------------------------------------------------------

    async purge(): Promise<void> {
        this.stmts.purge.run(this.sessionId);
        this.counts = { total: 0, handled: 0 };
        this.uncommittedHandled = 0;
        this.bufferedHandled.clear();
        this.fetchedThisRun.clear();
        this.openThisRun.clear();
        this.minOrder = undefined;
    }

    /** Raise-only, like crawlee's RequestQueue: a short-lived consumer never shortens the lock. */
    async setExpectedRequestProcessingTime(processingTimeSecs: number): Promise<void> {
        if (processingTimeSecs > this.lockSecs) this.lockSecs = processingTimeSecs;
    }

    async extendRequestProcessingTime(request: Request, extensionSecs: number): Promise<boolean> {
        if (this.disposed) return false;
        const id = this.idOf(request);
        if (id === undefined) return false;
        const { changes } = this.stmts.extend.run(Date.now(), extensionSecs * 1000, this.sessionId, id);
        return Number(changes) > 0;
    }

    private idOf(request: Request): number | undefined {
        if (request.id) return Number(request.id);
        const row = this.stmts.byKey.get(this.sessionId, request.uniqueKey) as Row | undefined;
        return row ? Number(row['id']) : undefined;
    }
}
