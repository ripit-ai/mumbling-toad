import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startDeadHost } from '../test-support/dead-host.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions } from './types.js';

const html = (body: string): FixtureRoute => ({ body: `<html><head><title>t</title></head><body>${body}</body></html>` });
// The fixture server answers chunked unless told the length; a static file server declares it.
const png = (bytes = 10): FixtureRoute => ({
    headers: { 'content-type': 'image/png', 'content-length': String(bytes) },
    body: 'x'.repeat(bytes),
});
const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

describe('CrawlEngine images', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    async function crawl(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, ...options });
        const written: number[] = [];
        const cb: EngineCallbacks = {
            onPagesWritten: (n) => written.push(n),
            onStatsUpdate: vi.fn(),
            onCrawlComplete: vi.fn(),
            onCrawlError: vi.fn(),
        };
        await new CrawlEngine(store, sid, cb).start('new');
        const path = (u: string) => new URL(u).pathname;
        const pages = store.pages.window(sid, 0, 1000).map((r) => path(r.url));
        const images = new Map(store.images.window(sid, 0, 1000).map((r) => [r.url.startsWith(site.url) ? path(r.url) : r.url, r]));
        const fetched = () => site.requests.map((r) => r.path);
        return { site, sid, pages, images, fetched, written, store };
    }

    it('records each page\u2019s images and fetches internal ones as images, never as pages', async () => {
        const { site, sid, pages, images, fetched, written, store: s } = await crawl({
            '/': html('<img src="/logo.png" alt="Logo" width="1" height="1"><img src="/hero.png"><a href="/about">a</a>'),
            '/about': html('<img src="/logo.png" alt="">'),
            '/logo.png': png(2048),
            '/hero.png': png(),
        });
        expect(pages.sort()).toEqual(['/', '/about']);
        expect(written.at(-1)).toBe(2);
        expect(images.get('/logo.png')).toMatchObject({
            statusCode: 200, fetchStatus: 'non-html', contentType: 'image/png', sizeBytes: 2048, pages: 2, noAlt: 1, alt: 'Logo',
        });
        expect(images.get('/hero.png')).toMatchObject({ statusCode: 200, pages: 1, noAlt: 1 });
        // Each image is fetched once, however many pages use it.
        expect(fetched().filter((p) => p === '/logo.png')).toHaveLength(1);
        expect(s.images.forPage(sid, `${site.url}/`).map((i) => [new URL(i.url).pathname, i.alt, i.hasWidth])).toEqual([
            ['/logo.png', 'Logo', true],
            ['/hero.png', null, false],
        ]);
    }, 20_000);

    it('lists external images without requesting them', async () => {
        const { images, pages } = await crawl({ '/': html('<img src="https://cdn.invalid/x.png" alt="x">') });
        expect(pages).toEqual(['/']);
        expect(images.get('https://cdn.invalid/x.png')).toMatchObject({ fetchStatus: null, statusCode: null, pages: 1 });
    }, 20_000);

    it('does not count images against Max Pages', async () => {
        const { pages, images } = await crawl(
            {
                '/': html('<img src="/a.png"><img src="/b.png"><img src="/c.png"><a href="/p2">2</a><a href="/p3">3</a>'),
                '/p2': html('<img src="/d.png">'),
                '/p3': html('p3'),
                '/a.png': png(), '/b.png': png(), '/c.png': png(), '/d.png': png(),
            },
            { maxPages: 2, maxConcurrency: 1 },
        );
        expect(pages).toHaveLength(2);
        // The images of both crawled pages are fetched, though the page budget is spent.
        for (const p of ['/a.png', '/b.png', '/c.png']) expect(images.get(p)?.statusCode).toBe(200);
        if (pages.includes('/p2')) expect(images.get('/d.png')?.statusCode).toBe(200);
    }, 20_000);

    it('fetches the images of a page at the maximum depth', async () => {
        const { images, pages } = await crawl(
            { '/': html('<a href="/deep">d</a>'), '/deep': html('<img src="/deep.png">'), '/deep.png': png() },
            { maxDepth: 1 },
        );
        expect(pages.sort()).toEqual(['/', '/deep']);
        expect(images.get('/deep.png')?.statusCode).toBe(200);
    }, 20_000);

    it('records an image request answered with an HTML error page as a broken image, and never parses it', async () => {
        const { images, pages, fetched } = await crawl({
            '/': html('<img src="/missing.png">'),
            '/missing.png': { status: 404, body: '<html><body><a href="/from-404">x</a></body></html>' },
        });
        expect(images.get('/missing.png')).toMatchObject({ statusCode: 404, fetchStatus: 'http-error' });
        expect(pages).toEqual(['/']);
        expect(fetched()).not.toContain('/from-404');
    }, 20_000);

    it('records a linked image (an <a href> to an image) as an image, not a page', async () => {
        const { images, pages } = await crawl({ '/': html('<a href="/photo.jpg">photo</a>'), '/photo.jpg': { headers: { 'content-type': 'image/jpeg' }, body: 'jpg' } });
        expect(pages).toEqual(['/']);
        expect(images.get('/photo.jpg')).toMatchObject({ statusCode: 200, contentType: 'image/jpeg', pages: 0 });
    }, 20_000);

    it('records an image robots.txt disallows as a blocked image, without fetching it', async () => {
        const { images, pages, fetched } = await crawl(
            {
                '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private/' },
                '/': html('<img src="/private/x.png">'),
                '/private/x.png': png(),
            },
            { respectRobotsTxt: true },
        );
        expect(pages).toEqual(['/']);
        expect(fetched()).not.toContain('/private/x.png');
        expect(images.get('/private/x.png')).toMatchObject({ fetchStatus: 'blocked-robots', statusCode: null });
    }, 20_000);

    it('records an image that fails to respond as a broken image', async () => {
        const dead = await startDeadHost();
        const { images } = await crawl({ '/': html(`<img src="${dead.url}/x.png">`) }, { crawlScope: 'subdomain' }).finally(dead.close);
        // Another port is another origin, but the same host: in scope, so it is fetched (and fails).
        expect(images.get(`${dead.url}/x.png`)?.fetchStatus).toBe('network-error');
    }, 30_000);
});
