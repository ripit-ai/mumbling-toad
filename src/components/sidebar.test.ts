import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink';
import { describe, expect, it } from 'vitest';
import type { CrawlStats } from '../crawler/types.js';
import { Sidebar, buildStatRows, clockRunning, elapsedMs } from './sidebar.js';

const STATS: CrawlStats = {
    pagesCrawled: 3, pagesInQueue: 0, errors: 0, blockedByRobots: 2, startTime: 0, endTime: 0, uniqueUrlsFound: 3,
    indexableCount: 3, nonIndexableCount: 0, statusCodes: {}, contentTypes: {},
    totalResponseTimeMs: 0, pausedDurationMs: 0,
};
const value = (stats: CrawlStats, label: string, now: number) => buildStatRows(stats, now).find((r) => r.label === label)?.value;

describe('buildStatRows', () => {
    it('shows the auto throttle pace only while throttled', () => {
        expect(value({ ...STATS, throttle: { concurrency: 2, delayMs: 1000 } }, 'Throttled:', 0)).toBe('2 workers · 1.0 s delay');
        expect(value({ ...STATS, throttle: { concurrency: 1, delayMs: 500 } }, 'Throttled:', 0)).toBe('1 worker · 0.5 s delay');
        expect(value({ ...STATS, throttle: null }, 'Throttled:', 0)).toBeUndefined();
        expect(value(STATS, 'Throttled:', 0)).toBeUndefined();
    });

    it('shows the robots.txt blocked count', () => {
        expect(value(STATS, 'Blocked (robots.txt):', 0)).toBe('2');
    });

    it('measures a running clock to now, less paused time', () => {
        const stats = { ...STATS, pagesCrawled: 60, startTime: 1_000_000, pausedDurationMs: 30_000 };
        expect(value(stats, 'Elapsed Time:', 1_000_000 + 90_000)).toBe('01:00');
        expect(value(stats, 'Pages/Second:', 1_000_000 + 90_000)).toBe('1.0');
        expect(value(stats, 'Elapsed Time:', 1_000_000 + 150_000)).toBe('02:00');
    });

    it('freezes a stopped clock at its end time, however late it is shown', () => {
        const stats = { ...STATS, pagesCrawled: 60, startTime: 1_000_000, endTime: 1_000_000 + 60_000 };
        for (const now of [1_000_000 + 60_000, 1_000_000 + 3_600_000, 9_000_000_000]) {
            expect(value(stats, 'Elapsed Time:', now)).toBe('01:00');
            expect(value(stats, 'Pages/Second:', now)).toBe('1.0');
        }
    });

    it('lists each status code class on its own row, in code order', () => {
        const rows = buildStatRows({ ...STATS, statusCodes: { '4xx': 2, '2xx': 40, '3xx': 5 } }, 0);
        const at = rows.findIndex((r) => r.label === 'Status Codes:');
        expect(rows.slice(at + 1, at + 4).map((r) => [r.type, r.label, r.value])).toEqual([
            ['pair', '2xx', '40'],
            ['pair', '3xx', '5'],
            ['pair', '4xx', '2'],
        ]);
        expect(rows[at + 4]?.label).toBe('Content Types:');
    });

    it('lists no status code rows before any response', () => {
        const rows = buildStatRows(STATS, 0);
        const at = rows.findIndex((r) => r.label === 'Status Codes:');
        expect(rows[at + 1]?.label).toBe('Content Types:');
    });

    it('shows how many pages are at each depth, in order, with a bar against the largest', () => {
        const rows = buildStatRows({ ...STATS, depths: { '11+': 1, '10': 5, '2': 100, '0': 1, '1': 50 } }, 0);
        const at = rows.findIndex((r) => r.label === 'Crawl Depth:');
        expect(rows.slice(at + 1).map((r) => [r.label, r.value])).toEqual([
            ['0   ▏', '1'],
            ['1   █████', '50'],
            ['2   ██████████', '100'],
            ['10  ▌', '5'],
            ['11+ ▏', '1'],
        ]);
    });

    it('leaves the depths out when every page is at depth 0, and for stats saved without them', () => {
        const labels = (stats: CrawlStats) => buildStatRows(stats, 0).map((r) => r.label);
        expect(labels({ ...STATS, depths: { '0': 40 } })).not.toContain('Crawl Depth:');
        expect(labels({ ...STATS, depths: {} })).not.toContain('Crawl Depth:');
        expect(labels(STATS)).not.toContain('Crawl Depth:');
    });

    it('shows no time before a crawl has started', () => {
        expect(elapsedMs(STATS, 5_000_000)).toBe(0);
        expect(value(STATS, 'Pages/Second:', 5_000_000)).toBe('0.0');
    });
});

describe('clockRunning', () => {
    it('runs only between a start and an end', () => {
        expect(clockRunning(STATS)).toBe(false);
        expect(clockRunning({ ...STATS, startTime: 1 })).toBe(true);
        expect(clockRunning({ ...STATS, startTime: 1, endTime: 2 })).toBe(false);
    });

    it('treats stats saved before endTime existed as running only if started', () => {
        const old = { ...STATS, startTime: 1 } as Partial<CrawlStats>;
        delete old.endTime;
        expect(clockRunning(old as CrawlStats)).toBe(true);
    });
});

describe('Sidebar clock', () => {
    /** Render the sidebar once and never give it new props: anything that changes afterwards, it changed itself. */
    const renderSidebar = (stats: CrawlStats) => {
        const stdout = Object.assign(new EventEmitter(), {
            columns: 40, rows: 30, isTTY: true, lastFrame: '',
            write(frame: string) { this.lastFrame = frame; return true; },
        });
        const app = render(React.createElement(Sidebar, { stats, availableHeight: 28 }), {
            stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false,
        });
        const elapsed = () => /Elapsed Time:\s+(\d\d:\d\d)/.exec(stdout.lastFrame)?.[1];
        return { app, elapsed };
    };
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('ticks on its own while the clock runs', async () => {
        const { app, elapsed } = renderSidebar({ ...STATS, startTime: Date.now() - 3_500 });
        try {
            await wait(50);
            expect(elapsed()).toBe('00:03');
            await wait(1_300);
            expect(elapsed()).toBe('00:04');
        } finally {
            app.unmount();
        }
    });

    it('stays put once the clock has stopped', async () => {
        const end = Date.now() - 60_000;
        const { app, elapsed } = renderSidebar({ ...STATS, startTime: end - 5_000, endTime: end });
        try {
            await wait(50);
            expect(elapsed()).toBe('00:05');
            await wait(1_300);
            expect(elapsed()).toBe('00:05');
        } finally {
            app.unmount();
        }
    });
});
