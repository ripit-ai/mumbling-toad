/**
 * Auto throttle (F30): slows the crawl when the server pushes back and speeds it back up when it recovers.
 * Pure state: the engine reports outcomes, applies `state.concurrency` to the crawler's concurrency system
 * and waits `state.delayMs` (on top of Request Delay) before each request.
 */

export interface ThrottleState {
    /** Parallel requests allowed. */
    concurrency: number;
    /** Added wait before each request, in ms. */
    delayMs: number;
}

export type ThrottleChange =
    | { kind: 'slower'; reason: string; state: ThrottleState }
    | { kind: 'faster'; state: ThrottleState }
    | { kind: 'normal'; state: ThrottleState };

/** Strain within this long of the last change belongs to the same burst (parallel requests failing together). */
export const STRAIN_DEBOUNCE_MS = 2_000;
export const MIN_DELAY_MS = 500;
export const MAX_DELAY_MS = 10_000;
/** Successes in a row, and time since the last change, before one step back. */
export const RECOVERY_SUCCESSES = 20;
export const RECOVERY_MS = 10_000;
/** Below this the added delay drops to none. */
const DROP_DELAY_MS = 250;

export class Throttle {
    private concurrency: number;
    private delayMs = 0;
    private successes = 0;
    private lastChange = -Infinity;

    constructor(private readonly baseConcurrency: number) {
        this.concurrency = Math.max(1, baseConcurrency);
    }

    get state(): ThrottleState {
        return { concurrency: this.concurrency, delayMs: this.delayMs };
    }

    get throttled(): boolean {
        return this.concurrency < this.baseConcurrency || this.delayMs > 0;
    }

    /** A 429/503 response or a request that got no response. Returns the change it made, if any. */
    strain(reason: string, now: number): ThrottleChange | null {
        this.successes = 0;
        if (now - this.lastChange < STRAIN_DEBOUNCE_MS) return null;
        const concurrency = Math.max(1, Math.floor(this.concurrency / 2));
        const delayMs = Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, this.delayMs * 2));
        if (concurrency === this.concurrency && delayMs === this.delayMs) return null;
        this.concurrency = concurrency;
        this.delayMs = delayMs;
        this.lastChange = now;
        return { kind: 'slower', reason, state: this.state };
    }

    /** Any other response. Returns the step back it made, if any. */
    success(now: number): ThrottleChange | null {
        if (!this.throttled) return null;
        this.successes++;
        if (this.successes < RECOVERY_SUCCESSES || now - this.lastChange < RECOVERY_MS) return null;
        this.concurrency = Math.min(this.baseConcurrency, this.concurrency + 1);
        const half = this.delayMs / 2;
        this.delayMs = half < DROP_DELAY_MS ? 0 : half;
        this.successes = 0;
        this.lastChange = now;
        return { kind: this.throttled ? 'faster' : 'normal', state: this.state };
    }
}
