import { describe, expect, it } from 'vitest';
import { Throttle } from './throttle.js';

describe('Throttle', () => {
    it('starts at the configured concurrency with no added delay', () => {
        const t = new Throttle(8);
        expect(t.state).toEqual({ concurrency: 8, delayMs: 0 });
        expect(t.throttled).toBe(false);
    });

    it('halves concurrency and doubles the delay (at least 500 ms) on strain', () => {
        const t = new Throttle(8);
        expect(t.strain('429', 0)).toEqual({ kind: 'slower', reason: '429', state: { concurrency: 4, delayMs: 500 } });
        expect(t.strain('503', 2_000)).toMatchObject({ state: { concurrency: 2, delayMs: 1_000 } });
        expect(t.throttled).toBe(true);
    });

    it('counts a burst of strain within 2 s once', () => {
        const t = new Throttle(10);
        t.strain('429', 0);
        for (let i = 1; i < 10; i++) expect(t.strain('429', i * 100)).toBeNull();
        expect(t.state).toEqual({ concurrency: 5, delayMs: 500 });
    });

    it('never goes below 1 worker or above a 10 s delay, and reports no change at the floor', () => {
        const t = new Throttle(2);
        for (let i = 0; i < 6; i++) t.strain('network', i * 2_000);
        expect(t.state).toEqual({ concurrency: 1, delayMs: 10_000 });
        expect(t.strain('network', 20_000)).toBeNull();
    });

    it('steps back after 20 successes in a row and 10 s since the last change, until full speed', () => {
        const t = new Throttle(4);
        t.strain('429', 0);
        t.strain('429', 2_000); // 1 worker, 1000 ms
        const succeed = (n: number, at: number) => {
            let last = null;
            for (let i = 0; i < n; i++) last = t.success(at) ?? last;
            return last;
        };
        expect(succeed(30, 5_000)).toBeNull(); // 30 in a row, but too soon after the change
        expect(t.success(12_000)).toEqual({ kind: 'faster', state: { concurrency: 2, delayMs: 500 } });
        expect(succeed(19, 30_000)).toBeNull(); // the count restarts at each step
        expect(t.success(30_000)).toEqual({ kind: 'faster', state: { concurrency: 3, delayMs: 250 } });
        expect(succeed(19, 45_000)).toBeNull();
        expect(t.success(45_000)).toEqual({ kind: 'normal', state: { concurrency: 4, delayMs: 0 } });
        expect(t.throttled).toBe(false);
        expect(succeed(40, 90_000)).toBeNull();
    });

    it('restarts the success count on strain', () => {
        const t = new Throttle(4);
        t.strain('429', 0);
        for (let i = 0; i < 19; i++) t.success(20_000);
        t.strain('429', 20_000);
        expect(t.success(40_000)).toBeNull();
    });

    it('treats a strain after recovery like the first one', () => {
        const t = new Throttle(1);
        expect(t.strain('429', 0)).toMatchObject({ state: { concurrency: 1, delayMs: 500 } });
    });
});
