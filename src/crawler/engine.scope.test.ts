import { afterEach, describe, expect, it, vi } from 'vitest';
import { UA_PRESETS } from '../constants.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions, CrawlStats } from './types.js';

const preset = (id: string) => {
    const p = UA_PRESETS.find((x) => x.id === id)!;
    return { userAgent: p.userAgent, robotsUserAgent: p.robotsUserAgent };
};
const GOOGLEBOT = preset('googlebot-desktop');
const TOAD = preset('mumblingtoad');

const page = (title: string, links: string[] = []) => ({
    body: `<html><head><title>${title}</title></head><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`,
});

function scopeSite(robots: string): Record<string, FixtureRoute> {
    return {
        '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: robots },
        '/': page('home', ['/a', '/private/x', '/b']),
        '/a': page('a', ['/a/deep']),
        '/a/deep': page('deep'),
        // A second link to the blocked URL: still one row and one count.
        '/b': page('b', ['/private/x']),
        '/private/x': page('private'),
    };
}

function callbacks() {
    const completed: CrawlStats[] = [];
    const cb: EngineCallbacks = {
        onPagesWritten: vi.fn(),
        onStatsUpdate: vi.fn(),
        onCrawlComplete: (stats) => completed.push(stats),
        onCrawlError: vi.fn(),
    };
    return { cb, completed };
}

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, readSitemaps: false };

describe('CrawlEngine scope options (depth, robots.txt, User-Agent)', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
        site = undefined;
    });

    async function crawl(options: Partial<CrawlOptions>, robots = 'User-agent: Googlebot\nDisallow: /private') {
        site = await startFixtureSite(scopeSite(robots));
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, ...options });
        const { cb, completed } = callbacks();
        await new CrawlEngine(store, sid, cb).start('new');
        const rows = store.pages.window(sid, 0, 100);
        const byPath = new Map(rows.map((r) => [new URL(r.url).pathname, r]));
        const fetched = site.requests.map((r) => r.path);
        return { sid, rows, byPath, fetched, completed, session: store.sessions.get(sid)! };
    }

    it('records a robots-blocked row for Googlebot and never fetches it', async () => {
        const { rows, byPath, fetched, completed, session } = await crawl({ ...GOOGLEBOT, respectRobotsTxt: true });
        expect(rows.filter((r) => r.fetchStatus === 'blocked-robots')).toHaveLength(1);
        const blocked = byPath.get('/private/x');
        expect(blocked).toBeDefined();
        expect(blocked!.fetchStatus).toBe('blocked-robots');
        expect(blocked!.statusCode).toBeNull();
        expect(blocked!.crawlDepth).toBe(-1);
        expect(blocked!.isIndexable).toBe(false);
        expect(blocked!.indexabilityReasons).toEqual(['blocked by robots.txt']);
        expect(fetched).not.toContain('/private/x');
        expect(completed[0]!.blockedByRobots).toBe(1);
        expect(session.stats?.blockedByRobots).toBe(1);
        // Blocked rows are not fetched pages.
        expect(completed[0]!.pagesCrawled).toBe(4);
    }, 20_000);

    it('counts a blocked URL once across a resume, and blocked rows do not use the max pages budget', async () => {
        site = await startFixtureSite(scopeSite('User-agent: Googlebot\nDisallow: /private'));
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, ...GOOGLEBOT, maxConcurrency: 1, maxPages: 2 });
        await new CrawlEngine(store, sid, callbacks().cb).start('new');
        expect(store.pages.countFetched(sid)).toBe(2);

        const session = store.sessions.get(sid)!;
        store.sessions.update(sid, { options: { ...session.options, maxPages: 10 }, status: 'running' });
        const { cb, completed } = callbacks();
        await new CrawlEngine(store, sid, cb).start('resume');

        const rows = store.pages.window(sid, 0, 100);
        expect(rows.filter((r) => r.fetchStatus === 'blocked-robots')).toHaveLength(1);
        expect(store.pages.countFetched(sid)).toBe(4); // /, /a, /b, /a/deep
        expect(completed[0]!.blockedByRobots).toBe(1);
        expect(completed[0]!.pagesCrawled).toBe(4);
    }, 30_000);

    it('fetches /private/x with the MumblingToad preset (the rule targets Googlebot only)', async () => {
        const { byPath, fetched, completed } = await crawl({ ...TOAD, respectRobotsTxt: true });
        expect(byPath.get('/private/x')!.fetchStatus).toBe('ok');
        expect(fetched).toContain('/private/x');
        expect(completed[0]!.blockedByRobots).toBe(0);
    }, 20_000);

    it('fetches /private/x when robots.txt is not respected', async () => {
        const { byPath, fetched } = await crawl({ ...GOOGLEBOT, respectRobotsTxt: false });
        expect(byPath.get('/private/x')!.fetchStatus).toBe('ok');
        expect(fetched).toContain('/private/x');
        expect(fetched).not.toContain('/robots.txt');
    }, 20_000);

    it('maxDepth 1 crawls the start page and its links, not deeper', async () => {
        const { byPath, fetched } = await crawl({ ...TOAD, maxDepth: 1 });
        expect(byPath.get('/a')!.crawlDepth).toBe(1);
        expect(byPath.has('/a/deep')).toBe(false);
        expect(fetched).not.toContain('/a/deep');
    }, 20_000);

    it('maxDepth 0 crawls only the start page', async () => {
        const { rows, fetched } = await crawl({ ...TOAD, maxDepth: 0 });
        expect(rows.map((r) => new URL(r.url).pathname)).toEqual(['/']);
        expect(fetched.filter((p) => p !== '/robots.txt')).toEqual(['/']);
    }, 20_000);

    // robots.txt itself is fetched by crawlee through its HTTP client, outside the pre-navigation hooks,
    // so it is left out here (respectRobotsTxt false): every page request carries the preset UA.
    it('sends the preset user-agent on every request', async () => {
        const { fetched } = await crawl({ ...GOOGLEBOT, respectRobotsTxt: false });
        expect(fetched.length).toBeGreaterThan(1);
        for (const r of site!.requests) expect(r.headers['user-agent']).toBe(GOOGLEBOT.userAgent);
    }, 20_000);

    it('a start URL disallowed by robots.txt gives one blocked row and a finished session', async () => {
        const t0 = Date.now();
        const { rows, fetched, session, completed } = await crawl(
            { ...GOOGLEBOT, respectRobotsTxt: true },
            'User-agent: Googlebot\nDisallow: /',
        );
        expect(Date.now() - t0).toBeLessThan(10_000);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.fetchStatus).toBe('blocked-robots');
        expect(new URL(rows[0]!.url).pathname).toBe('/');
        expect(fetched).toEqual(['/robots.txt']);
        expect(session.status).toBe('finished');
        expect(completed[0]!.blockedByRobots).toBe(1);
        expect(completed[0]!.pagesCrawled).toBe(0);
    }, 15_000);

    describe('include / exclude patterns', () => {
        function patternSite(): Record<string, FixtureRoute> {
            return {
                '/': page('home', ['/blog/a', '/blog/old', '/shop']),
                '/blog/a': page('a'),
                '/blog/old': page('old'),
                '/shop': page('shop'),
            };
        }
        async function run(options: Partial<CrawlOptions>) {
            site = await startFixtureSite(patternSite());
            store = Store.open(tmpFile());
            const sid = makeSession(store, `${site.url}/`, { ...FAST, ...TOAD, respectRobotsTxt: false, ...options });
            await new CrawlEngine(store, sid, callbacks().cb).start('new');
            return store.pages.window(sid, 0, 100).map((r) => new URL(r.url).pathname).sort();
        }

        it('include crawls the start URL (never filtered) and matching links only', async () => {
            expect(await run({ include: ['/blog/'] })).toEqual(['/', '/blog/a', '/blog/old']);
        }, 20_000);

        it('exclude skips matching links', async () => {
            expect(await run({ exclude: ['/blog/old'] })).toEqual(['/', '/blog/a', '/shop']);
        }, 20_000);
    });
});
