import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createListSession, createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startDeadHost } from '../test-support/dead-host.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlStats, CrawlOptions } from './types.js';

const FAST: CrawlOptions = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, maxConcurrency: 4, respectRobotsTxt: false, readSitemaps: false };
const ROUTES: Record<string, FixtureRoute> = {
    '/': { body: '<html><body><a href="/busy">busy</a><a href="/a">a</a></body></html>' },
    '/busy': { status: 429, headers: { 'retry-after': '0' }, body: 'slow down' },
    '/a': { body: '<html><body>a</body></html>' },
};

describe('CrawlEngine auto throttle', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
    });

    async function crawl(options: Partial<CrawlOptions>) {
        site = await startFixtureSite(ROUTES);
        store = Store.open(tmpFile());
        const logs: string[] = [];
        const updates: CrawlStats[] = [];
        let final: CrawlStats | undefined;
        const callbacks: EngineCallbacks = {
            onPagesWritten: vi.fn(), onStatsUpdate: (s) => updates.push(s), onCrawlComplete: (s) => { final = s; }, onCrawlError: vi.fn(),
            onLogMessage: (level, message) => logs.push(`${level} ${message}`),
        };
        const session = createSession(store, `${site.url}/`, { ...FAST, ...options });
        const engine = new CrawlEngine(store, session.id, callbacks, { maxRequestRetries: 1 });
        await engine.start('new');
        return { logs, final: final!, engine };
    }

    it('slows down on a 429, logs it once, and clears the state when the crawl ends', async () => {
        const { logs, final } = await crawl({ autoThrottle: true });
        const slow = logs.filter((l) => l.includes('Server is struggling'));
        expect(slow).toEqual(['WARNING Server is struggling (429): slowing to 2 workers, 0.5 s delay']);
        expect(final.throttle ?? null).toBeNull();
        expect(final.pagesCrawled).toBe(3);
    }, 30_000);

    it('waits out a delay longer than the request timeout instead of timing the request out', async () => {
        site = await startFixtureSite({ '/': { body: '<html><body>home</body></html>' } });
        store = Store.open(tmpFile());
        let final: CrawlStats | undefined;
        const callbacks: EngineCallbacks = {
            onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: (s) => { final = s; }, onCrawlError: vi.fn(), onLogMessage: vi.fn(),
        };
        const session = createSession(store, `${site.url}/`, { ...FAST, requestDelayMs: 1500 });
        await new CrawlEngine(store, session.id, callbacks, { requestHandlerTimeoutSecs: 1, maxRequestRetries: 0 }).start('new');
        expect(final!.errors).toBe(0);
        expect(store.pages.getByUrl(session.id, `${site.url}/`)!.statusCode).toBe(200);
    }, 30_000);

    it('does not slow down for a host that never answered (a dead URL in a list)', async () => {
        site = await startFixtureSite({ '/a': { body: '<html><body>a</body></html>' }, '/b': { body: '<html><body>b</body></html>' } });
        store = Store.open(tmpFile());
        const logs: string[] = [];
        const callbacks: EngineCallbacks = {
            onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(),
            onLogMessage: (level, message) => logs.push(`${level} ${message}`),
        };
        const dead = await startDeadHost();
        const session = createListSession(store, [`${site.url}/a`, `${dead.url}/gone`, `${site.url}/b`], 'urls.txt', FAST);
        await new CrawlEngine(store, session.id, callbacks, { maxRequestRetries: 1 }).start('new').finally(dead.close);
        expect(store.pages.getByUrl(session.id, `${dead.url}/gone`)!.fetchStatus).toBe('network-error');
        expect(logs.filter((l) => l.includes('Server is struggling'))).toEqual([]);
    }, 30_000);

    it('does nothing with auto throttle off', async () => {
        const { logs, final } = await crawl({ autoThrottle: false });
        expect(logs.some((l) => l.includes('Server is struggling'))).toBe(false);
        expect(final.throttle ?? null).toBeNull();
    }, 30_000);
});
