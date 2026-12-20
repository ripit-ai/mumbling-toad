import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions } from './types.js';

const html = (body: string): FixtureRoute => ({ body: `<html><head><title>t</title></head><body>${body}</body></html>` });
const xml = (body: string, delayMs?: number): FixtureRoute => ({ headers: { 'content-type': 'application/xml' }, body, delayMs });
const urlset = (...locs: string[]) =>
    `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`;
const robots = (body: string): FixtureRoute => ({ headers: { 'content-type': 'text/plain' }, body });
const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false };

describe('CrawlEngine XML sitemaps', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    function callbacks() {
        const logs: string[] = [];
        const cb: EngineCallbacks = {
            onPagesWritten: vi.fn(),
            onStatsUpdate: vi.fn(),
            onCrawlComplete: vi.fn(),
            onCrawlError: vi.fn(),
            onLogMessage: (level, message) => logs.push(`${level} ${message}`),
        };
        return { cb, logs };
    }

    async function run(routesFor: (base: string) => Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}) {
        // Routes need the site's base URL: start with a placeholder table, then fill it in.
        const table: Record<string, FixtureRoute> = {};
        const site = await startFixtureSite(table);
        sites.push(site);
        Object.assign(table, routesFor(site.url));
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, ...options });
        const { cb, logs } = callbacks();
        await new CrawlEngine(store, sid, cb).start('new');
        const pages = new Map(store.pages.window(sid, 0, 1000).map((p) => [new URL(p.url).pathname, p]));
        const fetched = () => site.requests.map((r) => r.path);
        return { site, sid, pages, fetched, logs, store };
    }

    it('reads the sitemap robots.txt names and crawls its URLs after the linked pages', async () => {
        const { pages, sid, site, logs, store: s } = await run((b) => ({
            '/robots.txt': robots(`Sitemap: ${b}/sitemap.xml`),
            '/': html('<a href="/a">a</a>'),
            '/a': html('<a href="/b">b</a>'),
            '/b': html('b'),
            '/only-in-sitemap': html('orphan'),
            '/sitemap.xml': xml(urlset(`${b}/`, `${b}/b`, `${b}/only-in-sitemap`, 'https://other.test/x')),
            // Free slots must not take sitemap URLs while a page whose links are still coming is in flight.
        }), { maxConcurrency: 4 });
        expect([...pages.keys()].sort()).toEqual(['/', '/a', '/b', '/only-in-sitemap']);
        // Linked first: /b keeps its link depth; the sitemap-only page is crawled at depth 1.
        expect(pages.get('/b')!.crawlDepth).toBe(2);
        expect(pages.get('/only-in-sitemap')!.crawlDepth).toBe(1);
        expect(s.sitemaps.list(sid)).toMatchObject([{ url: `${site.url}/sitemap.xml`, statusCode: 200, urlCount: 4 }]);
        expect(s.sitemaps.sitemapsOf(sid, `${site.url}/b`)).toEqual([`${site.url}/sitemap.xml`]);
        expect(s.sitemaps.sitemapsOf(sid, 'https://other.test/x')).toEqual([`${site.url}/sitemap.xml`]);
        expect(s.sessions.get(sid)!.sitemapsReadAt).toEqual(expect.any(Number));
        expect(logs).toContain('INFO Read 1 sitemap (4 URLs)');
    }, 20_000);

    it('records sitemap URLs without crawling them when Crawl sitemap URLs is off', async () => {
        const { pages, sid, site, store: s } = await run(
            (b) => ({ '/': html('home'), '/only': html('x'), '/sitemap.xml': xml(urlset(`${b}/only`)) }),
            { crawlSitemapUrls: false },
        );
        expect([...pages.keys()]).toEqual(['/']);
        expect(s.sitemaps.sitemapsOf(sid, `${site.url}/only`)).toEqual([`${site.url}/sitemap.xml`]);
    }, 20_000);

    it('neither fetches robots.txt nor /sitemap.xml when Read XML sitemaps is off', async () => {
        const { fetched } = await run(() => ({ '/': html('home'), '/sitemap.xml': xml(urlset()) }), { readSitemaps: false });
        expect(fetched()).toEqual(['/']);
    }, 20_000);

    it('does not crawl sitemap URLs at Max Depth 0', async () => {
        const { pages } = await run((b) => ({ '/': html('home'), '/only': html('x'), '/sitemap.xml': xml(urlset(`${b}/only`)) }), { maxDepth: 0 });
        expect([...pages.keys()]).toEqual(['/']);
    }, 20_000);

    it('reads a sitemap file whatever the include patterns, and crawls only the listed URLs they allow', async () => {
        const { pages, fetched } = await run(
            (b) => ({
                '/': html('<a href="/blog/">blog</a>'),
                '/blog/': html('<a href="/blog/one">1</a>'),
                '/blog/one': html('1'),
                '/blog/two': html('2'),
                '/shop/x': html('x'),
                '/sitemap.xml': xml(urlset(`${b}/blog/two`, `${b}/shop/x`)),
            }),
            { include: ['/blog/'] },
        );
        expect(fetched()).toContain('/sitemap.xml');
        expect([...pages.keys()].sort()).toEqual(['/', '/blog/', '/blog/one', '/blog/two']);
    }, 20_000);

    it('waits for a slow sitemap before finishing', async () => {
        const { pages } = await run((b) => ({
            '/': html('home'),
            '/late': html('late'),
            '/sitemap.xml': xml(urlset(`${b}/late`), 1_500),
        }));
        expect([...pages.keys()].sort()).toEqual(['/', '/late']);
    }, 20_000);

    it('does not read the sitemaps again on resume once they were read', async () => {
        const table: Record<string, FixtureRoute> = {};
        const site = await startFixtureSite(table);
        sites.push(site);
        Object.assign(table, { '/': html('<a href="/a">a</a>'), '/a': html('a'), '/sitemap.xml': xml(urlset(`${site.url}/a`)) });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, maxPages: 1 });
        await new CrawlEngine(store, sid, callbacks().cb).start('new');
        const before = site.requests.filter((r) => r.path === '/sitemap.xml').length;
        expect(before).toBe(1);
        store.sessions.update(sid, { options: { ...store.sessions.get(sid)!.options, maxPages: 10 } });
        await new CrawlEngine(store, sid, callbacks().cb).start('resume');
        expect(site.requests.filter((r) => r.path === '/sitemap.xml')).toHaveLength(1);
        expect(store.pages.count(sid)).toBe(2);
    }, 20_000);

    it('stops promptly while a sitemap is still loading, leaving the sitemaps unread', async () => {
        const table: Record<string, FixtureRoute> = {};
        const site = await startFixtureSite(table);
        sites.push(site);
        Object.assign(table, { '/': html('home'), '/sitemap.xml': xml(urlset(`${site.url}/x`), 5_000) });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const engine = new CrawlEngine(store, sid, callbacks().cb);
        const done = engine.start('new');
        while (!site.requests.some((r) => r.path === '/sitemap.xml')) await new Promise((r) => setTimeout(r, 20));
        const t = Date.now();
        engine.abort();
        await done;
        expect(Date.now() - t).toBeLessThan(2_000);
        expect(store.sessions.get(sid)).toMatchObject({ status: 'stopped', sitemapsReadAt: null });
    }, 20_000);

    it('finishes when a sitemap body never ends, recording it as failed', async () => {
        const table: Record<string, FixtureRoute> = {};
        const site = await startFixtureSite(table);
        sites.push(site);
        Object.assign(table, { '/': html('home'), '/sitemap.xml': { ...xml('<urlset><url>'), neverEnd: true } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const t = Date.now();
        await new CrawlEngine(store, sid, callbacks().cb, { requestHandlerTimeoutSecs: 1 }).start('new');
        expect(Date.now() - t).toBeLessThan(6_000);
        expect(store.sessions.get(sid)!.status).toBe('finished');
        expect(store.sitemaps.list(sid)).toMatchObject([{ url: `${site.url}/sitemap.xml`, fetchStatus: 'network-error' }]);
    }, 20_000);

    it('cancels an unfinished sitemap download on stop', async () => {
        const table: Record<string, FixtureRoute> = {};
        const site = await startFixtureSite(table);
        sites.push(site);
        Object.assign(table, { '/': html('home'), '/sitemap.xml': { ...xml('<urlset><url>'), neverEnd: true } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const engine = new CrawlEngine(store, sid, callbacks().cb);
        const done = engine.start('new');
        while (!site.requests.some((r) => r.path === '/sitemap.xml')) await new Promise((r) => setTimeout(r, 20));
        engine.abort();
        await done;
        const sitemapRequest = () => site.requests.find((r) => r.path === '/sitemap.xml')!;
        const deadline = Date.now() + 15_000;
        while (sitemapRequest().writableFinished === undefined && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
        // The connection was closed by the client (the response never finished on the server's side).
        expect(sitemapRequest().writableFinished).toBe(false);
    }, 20_000);

    it('never requests a sitemap outside the crawl scope', async () => {
        const { fetched, sid, store: s } = await run(() => ({
            '/robots.txt': robots('Sitemap: http://127.0.0.2:9/s.xml'),
            '/': html('home'),
        }));
        expect(fetched().sort()).toEqual(['/', '/robots.txt']);
        expect(s.sitemaps.list(sid)).toMatchObject([{ url: 'http://127.0.0.2:9/s.xml', errorMessage: 'outside the crawl scope' }]);
    }, 20_000);
});
