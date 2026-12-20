import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NewPage, PageData } from '../crawler/types.js';
import { Store } from '../storage/store.js';
import { makeNewPage, makePage, makeSession, seedPages } from '../test-support/pages.js';
import { formatCellText, formatDepthCell, formatStatusCell, windowRange } from './table-window.js';

const newPage = makeNewPage;
const asPage = (p: NewPage): PageData => makePage(p.url, p);

describe('windowRange', () => {
    it('clamps the window to the end of the data', () => {
        expect(windowRange(100, 95, 10)).toEqual({ offset: 90, limit: 10 });
    });

    it('limits the window to the rows that exist', () => {
        expect(windowRange(5, 0, 10)).toEqual({ offset: 0, limit: 5 });
    });

    it('handles an empty table and negative offsets', () => {
        expect(windowRange(0, 0, 10)).toEqual({ offset: 0, limit: 0 });
        expect(windowRange(50, -3, 10)).toEqual({ offset: 0, limit: 10 });
    });
});

describe('formatStatusCell', () => {
    it('renders a status code as text', () => {
        expect(formatStatusCell(asPage(newPage('https://e.com/')))).toBe('200');
    });

    it('renders a robots-blocked row without a status as "blocked"', () => {
        const p = asPage(newPage('https://e.com/', { statusCode: null, fetchStatus: 'blocked-robots' }));
        expect(formatStatusCell(p)).toBe('blocked');
    });

    it('renders other rows without a status (network errors) as an em dash', () => {
        const p = asPage(newPage('https://e.com/', { statusCode: null, fetchStatus: 'network-error' }));
        expect(formatStatusCell(p)).toBe('—');
    });
});

describe('formatDepthCell', () => {
    it('renders -1 as an em dash and other depths as numbers', () => {
        expect(formatDepthCell(asPage(newPage('https://e.com/', { crawlDepth: -1 })))).toBe('—');
        expect(formatDepthCell(asPage(newPage('https://e.com/', { crawlDepth: 3 })))).toBe('3');
    });
});

describe('HTML Size column', () => {
    it('shows a readable size, blank when unknown', () => {
        expect(formatCellText(asPage(newPage('https://e.com/', { htmlBytes: 2048 })), 'htmlBytes', 11)).toBe('2.0 KB');
        expect(formatCellText(asPage(newPage('https://e.com/', { htmlBytes: null })), 'htmlBytes', 11)).toBe('');
    });
});

describe('window reads on a 100k-row session (Review Focus 4)', () => {
    const TOTAL = 100_000;
    const VISIBLE = 30;
    let store: Store;
    let sid: number;

    beforeAll(() => {
        store = Store.open(':memory:');
        sid = makeSession(store);
        seedPages(store, sid, TOTAL);
    }, 60_000);

    afterAll(() => store.close());

    it('reads exactly the visible window per scroll step, each in under 50 ms', () => {
        const getRows = vi.fn((offset: number, limit: number) => store.pages.window(sid, offset, limit));
        const total = store.pages.count(sid);
        expect(total).toBe(TOTAL);

        // Scroll positions: top, a few steps, middle, near the end, the end (follow mode).
        const steps = [0, 1, 2, 3, 500, 50_000, 50_001, 99_000, TOTAL - VISIBLE - 1, TOTAL];
        const times: number[] = [];
        for (const scrollOffset of steps) {
            const { offset, limit } = windowRange(total, scrollOffset, VISIBLE);
            const t0 = performance.now();
            const rows = getRows(offset, limit);
            times.push(performance.now() - t0);
            expect(rows).toHaveLength(VISIBLE);
            expect(rows[0]!.url).toBe(`https://e.com/p${offset}`);
        }

        expect(getRows).toHaveBeenCalledTimes(steps.length);
        for (const call of getRows.mock.calls) expect(call[1]).toBe(VISIBLE);
        for (const t of times) expect(t).toBeLessThan(50);
    });
});
