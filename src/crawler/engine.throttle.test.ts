import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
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

    it('does nothing with auto throttle off', async () => {
        const { logs, final } = await crawl({ autoThrottle: false });
        expect(logs.some((l) => l.includes('Server is struggling'))).toBe(false);
        expect(final.throttle ?? null).toBeNull();
    }, 30_000);
});
