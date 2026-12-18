import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { HostMapClient } from '../test-support/host-map-client.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions, CrawlStats } from './types.js';

const page = (title: string, links: string[] = []): FixtureRoute => ({
    body: `<html><head><title>${title}</title></head><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`,
});
const redirect = (location: string): FixtureRoute => ({ status: 301, headers: { location } });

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

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

/** Routes keyed by `<host><path>`; the fixture picks the route from the x-test-host header. */
type HostRoutes = Record<string, FixtureRoute>;

describe('CrawlEngine crawl scope', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    /** One fixture site serving every mapped host; `hosts` lists the hosts the client may reach. */
    async function setup(routes: HostRoutes, hosts: string[]) {
        const handler = (path: string) => (req: IncomingMessage): FixtureRoute =>
            routes[`${String(req.headers['x-test-host'])}${path}`] ?? { status: 404, body: 'Not found' };
        const paths = new Set(Object.keys(routes).map((k) => k.slice(k.indexOf('/'))));
        paths.add('/robots.txt');
        const site = await startFixtureSite(Object.fromEntries([...paths].map((p) => [p, handler(p)])));
        sites.push(site);
        const client = new HostMapClient(Object.fromEntries(hosts.map((h) => [h, site.url])));
        store = Store.open(tmpFile());
        return { site, client, store };
    }

    async function crawl(startUrl: string, routes: HostRoutes, hosts: string[], options: Partial<CrawlOptions> = {}) {
        const { client, store: s } = await setup(routes, hosts);
        const sid = makeSession(s, startUrl, { ...FAST, ...options });
        const { cb, completed } = callbacks();
        await new CrawlEngine(s, sid, cb, { innerHttpClient: client }).start('new');
        const rows = s.pages.window(sid, 0, 1000);
        const row = (url: string) => rows.find((r) => r.url === url);
        return { client, rows, row, completed, session: s.sessions.get(sid)!, sid };
    }

    it('subdomain: a start redirect from the apex to its www twin is crawled', async () => {
        const { client, row } = await crawl(
            'http://example.test/',
            {
                'example.test/': redirect('http://www.example.test/'),
                'www.example.test/': page('home', ['/a']),
                'www.example.test/a': page('a'),
            },
            ['example.test', 'www.example.test'],
        );
        expect(row('http://example.test/')).toMatchObject({ redirectUrl: 'http://www.example.test/' });
        expect(row('http://www.example.test/')).toMatchObject({ fetchStatus: 'ok', statusCode: 200 });
        expect(row('http://www.example.test/a')).toMatchObject({ fetchStatus: 'ok' });
        expect(client.requestsTo('www.example.test')).toHaveLength(2);
    }, 20_000);

    it('subdomain: a start redirect from www to the apex (reverse twin) is crawled', async () => {
        const { row } = await crawl(
            'http://www.example.test/',
            {
                'www.example.test/': redirect('http://example.test/'),
                'example.test/': page('home', ['/a']),
                'example.test/a': page('a'),
            },
            ['example.test', 'www.example.test'],
        );
        expect(row('http://example.test/a')).toMatchObject({ fetchStatus: 'ok' });
    }, 20_000);

    it('subdomain: a start redirect to shop.example.test gives one redirect row and no request to shop', async () => {
        const { client, rows, session } = await crawl(
            'http://example.test/',
            { 'example.test/': redirect('http://shop.example.test/'), 'shop.example.test/': page('shop') },
            ['example.test', 'shop.example.test'],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ url: 'http://example.test/', redirectUrl: 'http://shop.example.test/' });
        expect(client.requestsTo('shop.example.test')).toEqual([]);
        expect(session.scopeHost).toBeNull();
    }, 20_000);

    it('domain: a start redirect to shop.example.test is crawled, and links to blog.example.test are fetched', async () => {
        const { client, row } = await crawl(
            'http://example.test/',
            {
                'example.test/': redirect('http://shop.example.test/'),
                'shop.example.test/': page('shop', ['http://blog.example.test/post']),
                'blog.example.test/post': page('post'),
            },
            ['example.test', 'shop.example.test', 'blog.example.test'],
            { crawlScope: 'domain' },
        );
        expect(row('http://shop.example.test/')).toMatchObject({ fetchStatus: 'ok' });
        expect(row('http://blog.example.test/post')).toMatchObject({ fetchStatus: 'ok' });
        expect(client.requestsTo('blog.example.test')).toHaveLength(1);
    }, 20_000);

    for (const crawlScope of ['subdomain', 'domain'] as const) {
        it(`${crawlScope}: a start redirect to another domain makes no request to it`, async () => {
            // other.test is unmapped: a request to it would throw and be recorded in client.requested.
            const { client, rows } = await crawl(
                'http://example.test/',
                { 'example.test/': redirect('http://other.test/') },
                ['example.test'],
                { crawlScope },
            );
            expect(client.requestsTo('other.test')).toEqual([]);
            expect(rows).toHaveLength(1);
        }, 20_000);
    }

    it('stores a link to an out-of-scope host as an external edge and never requests it', async () => {
        const { client, sid } = await crawl(
            'http://example.test/',
            { 'example.test/': page('home', ['http://shop.example.test/x', 'http://other.test/y']) },
            ['example.test'],
        );
        expect(client.requestsTo('shop.example.test')).toEqual([]);
        expect(client.requestsTo('other.test')).toEqual([]);
        const edges = store!.links.outlinks(sid, 'http://example.test/', 0, 10);
        expect(edges.map((e) => [e.toUrl, e.isInternal])).toEqual(
            expect.arrayContaining([['http://shop.example.test/x', false], ['http://other.test/y', false]]),
        );
    }, 20_000);

    it('resumes a saved session with no crawlScope and a stored scope_host with both hosts in scope', async () => {
        const { client, store: s } = await setup(
            {
                'example.test/': page('home', ['/a']),
                'example.test/a': page('a', ['http://legacy.test/x']),
                'legacy.test/x': page('legacy'),
            },
            ['example.test', 'legacy.test'],
        );
        const sid = makeSession(s, 'http://example.test/', { ...FAST, maxConcurrency: 1, maxPages: 1 });
        await new CrawlEngine(s, sid, callbacks().cb, { innerHttpClient: client }).start('new');
        expect(s.pages.countFetched(sid)).toBe(1);

        // An older session: options saved before crawlScope existed, and a host adopted by the old start chain.
        const legacy: Partial<CrawlOptions> = { ...s.sessions.get(sid)!.options, maxPages: 10 };
        delete legacy.crawlScope;
        s.db.prepare("UPDATE sessions SET options_json = ?, scope_host = 'legacy.test', status = 'running' WHERE id = ?")
            .run(JSON.stringify(legacy), sid);
        expect(s.sessions.get(sid)!.options.crawlScope).toBe('subdomain');

        await new CrawlEngine(s, sid, callbacks().cb, { innerHttpClient: client }).start('resume');
        expect(s.pages.window(sid, 0, 100).find((r) => r.url === 'http://legacy.test/x')).toMatchObject({ fetchStatus: 'ok' });
        expect(client.requestsTo('legacy.test')).toHaveLength(1);
    }, 30_000);

    it('does not follow a robots.txt redirect to another domain; the crawl proceeds as allow-all', async () => {
        const { client, row } = await crawl(
            'http://example.test/',
            {
                'example.test/robots.txt': redirect('http://other.test/robots.txt'),
                'example.test/': page('home', ['/private']),
                'example.test/private': page('private'),
            },
            ['example.test'],
            { respectRobotsTxt: true },
        );
        expect(client.requestsTo('other.test')).toEqual([]);
        expect(row('http://example.test/private')).toMatchObject({ fetchStatus: 'ok' });
    }, 20_000);

    it('honours an in-scope robots.txt redirect (apex to www twin): its Disallow applies', async () => {
        const { client, row } = await crawl(
            'http://example.test/',
            {
                'example.test/robots.txt': redirect('http://www.example.test/robots.txt'),
                'www.example.test/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' },
                'example.test/': page('home', ['/private']),
                'example.test/private': page('private'),
            },
            ['example.test', 'www.example.test'],
            { respectRobotsTxt: true },
        );
        expect(client.requestsTo('www.example.test')).toEqual(['http://www.example.test/robots.txt']);
        expect(row('http://example.test/private')).toMatchObject({ fetchStatus: 'blocked-robots' });
    }, 20_000);
});
