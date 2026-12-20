import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { NO_AUDIT_FIELDS, type NewPage } from '../crawler/types.js';
import { rebuildStats } from './stats.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

function page(url: string, over: Partial<NewPage> = {}): NewPage {
    return {
        url,
        finalUrl: url,
        statusCode: 200,
        fetchStatus: 'ok',
        errorMessage: null,
        contentType: 'text/html; charset=utf-8',
        responseTimeMs: 100,
        ttfbMs: null,
        htmlBytes: null,
        crawlDepth: 0,
        title: 't',
        metaDescription: '',
        h1: '',
        wordCount: 5,
        canonical: '',
        metaRobots: '',
        xRobotsTag: '',
        isIndexable: true,
        indexabilityReasons: [],
        redirectUrl: null,
        redirectType: null,
        outlinksCount: 0,
        crawledAt: 1,
        screenshotPath: null,
        custom: null,
        ...NO_AUDIT_FIELDS,
        ...over,
    };
}

describe('rebuildStats', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        const s = store.sessions.create({
            startUrl: 'https://a.test/',
            options: {
                ...DEFAULT_CRAWL_OPTIONS,
                maxConcurrency: 1,
                requestDelayMs: 0,
                maxPages: 10,
                maxDepth: 3,
                respectRobotsTxt: true,
                renderJs: false,
                userAgent: 'x',
                robotsUserAgent: 'x',
                include: [],
                exclude: [],
                crawlScope: 'subdomain',
            },
            appVersion: '1',
            crawleeVersion: '1',
        });
        sid = s.id;
        store.sessions.update(sid, { pausedDurationMs: 1234 });
    });
    afterEach(() => store.close());

    it('counts a render-error row as an error', () => {
        store.pages.upsert(sid, page('https://a.test/ok'));
        store.pages.upsert(sid, page('https://a.test/bad', { fetchStatus: 'render-error', isIndexable: false }));
        expect(rebuildStats(store, sid, 0).errors).toBe(1);
    });

    it('aggregates stats from page rows', () => {
        const p = store.pages;
        p.upsert(sid, page('https://a.test/1'));
        p.upsert(sid, page('https://a.test/2'));
        p.upsert(sid, page('https://a.test/3', { isIndexable: false, contentType: 'application/pdf' }));
        p.upsert(sid, page('https://a.test/r', { statusCode: 301, fetchStatus: 'redirect', responseTimeMs: 10 }));
        p.upsert(sid, page('https://a.test/404', { statusCode: 404, fetchStatus: 'http-error', isIndexable: false }));
        p.upsert(
            sid,
            page('https://a.test/net', {
                statusCode: null,
                fetchStatus: 'network-error',
                contentType: '',
                responseTimeMs: 5000,
                isIndexable: false,
            }),
        );
        p.upsert(
            sid,
            page('https://a.test/blocked', {
                statusCode: null,
                fetchStatus: 'blocked-robots',
                contentType: '',
                responseTimeMs: 7,
                isIndexable: false,
            }),
        );

        const stats = rebuildStats(store, sid, 4);
        const session = store.sessions.get(sid)!;
        expect(stats.pagesCrawled).toBe(6);
        expect(stats.errors).toBe(2);
        expect(stats.blockedByRobots).toBe(1);
        expect(stats.statusCodes).toEqual({ '2xx': 3, '3xx': 1, '4xx': 1 });
        expect(stats.contentTypes).toEqual({ 'text/html': 4, 'application/pdf': 1 });
        expect(stats.indexableCount).toBe(3);
        expect(stats.nonIndexableCount).toBe(3);
        expect(stats.totalResponseTimeMs).toBe(100 * 4 + 10);
        expect(stats.pagesInQueue).toBe(4);
        expect(stats.uniqueUrlsFound).toBe(10);
        expect(stats.pausedDurationMs).toBe(1234);
        expect(stats.startTime).toBe(session.startedAt);
    });

    it('counts fetched pages by depth, those past 10 together', () => {
        const at = (path: string, crawlDepth: number, over: Partial<NewPage> = {}) => store.pages.upsert(sid, page(`https://a.test/${path}`, { crawlDepth, ...over }));
        at('', 0);
        at('a', 1);
        at('b', 1, { fetchStatus: 'redirect', statusCode: 301 });
        at('ten', 10);
        at('eleven', 11);
        at('forty', 40);
        at('blocked', -1, { fetchStatus: 'blocked-robots', statusCode: null });
        expect(rebuildStats(store, sid, 0).depths).toEqual({ '0': 1, '1': 2, '10': 1, '11+': 2 });
    });

    it('stops the clock of a stored session at the end of its last run', () => {
        // A run saved by this version records its own start and end.
        store.sessions.update(sid, { stats: { ...rebuildStats(store, sid, 0), startTime: 5_000, endTime: 65_000 } });
        const stats = rebuildStats(store, sid, 0);
        expect(stats.startTime).toBe(5_000);
        expect(stats.endTime).toBe(65_000);
    });

    it('stops the clock of a session saved before end times were kept at endedAt, else its last heartbeat', () => {
        const old = { ...rebuildStats(store, sid, 0) } as Partial<ReturnType<typeof rebuildStats>>;
        delete old.endTime;
        // Stopped, so its old heartbeat is kept (a running session's stale one is cleared as a crash).
        store.sessions.update(sid, { status: 'stopped', stats: old as ReturnType<typeof rebuildStats>, endedAt: null, heartbeatAt: 40_000 });
        expect(rebuildStats(store, sid, 0).endTime).toBe(40_000);
        store.sessions.update(sid, { endedAt: 50_000 });
        expect(rebuildStats(store, sid, 0).endTime).toBe(50_000);
    });

    it('never leaves the clock of a stored session running', () => {
        store.sessions.update(sid, { stats: null, endedAt: null, heartbeatAt: null });
        expect(rebuildStats(store, sid, 0).endTime).toBeGreaterThan(0);
    });

    it('returns zeros for an empty session', () => {
        const stats = rebuildStats(store, sid, 0);
        expect(stats.pagesCrawled).toBe(0);
        expect(stats.statusCodes).toEqual({});
        expect(stats.totalResponseTimeMs).toBe(0);
    });
});
