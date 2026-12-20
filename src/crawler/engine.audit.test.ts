import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks, type EngineTuning } from './engine.js';
import type { RenderInput, RendererLike } from './renderer.js';
import type { CrawlOptions, PageData } from './types.js';

const html = (body: string, head = '', headers: Record<string, string> = {}): FixtureRoute => ({
    headers,
    body: `<html><head>${head}</head><body>${body}</body></html>`,
});
const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

describe('CrawlEngine audit fields', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    async function crawl(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}, tuning: EngineTuning = {}) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        const base = site.url;
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${base}/`, { ...FAST, ...options });
        const logs: string[] = [];
        const cb: EngineCallbacks = {
            onPagesWritten: vi.fn(),
            onStatsUpdate: vi.fn(),
            onCrawlComplete: vi.fn(),
            onCrawlError: vi.fn(),
            onLogMessage: (level, message) => logs.push(`${level} ${message}`),
        };
        await new CrawlEngine(store, sid, cb, tuning).start('new');
        const rows = store.pages.window(sid, 0, 1000);
        const byPath = new Map<string, PageData>(rows.map((r) => [new URL(r.url).pathname, r]));
        const fetched = () => site.requests.map((r) => r.path);
        return { site, base, sid, rows, byPath, links: store.links, logs, fetched };
    }

    it('stores audit fields for HTML, directives for 2xx non-HTML, and queues canonical targets', async () => {
        const { byPath, fetched, links, sid, base } = await crawl({
            '/': { headers: { link: '</hdr>; rel="canonical"', 'strict-transport-security': 'max-age=1' },
                body: '<html><head><title>A</title><link rel="canonical" href="/canon"></head><body><title>B</title>' +
                    '<h2>x</h2><h1>Main</h1><h1>Second</h1><a href="/doc.pdf">pdf</a>' +
                    '<a href="https://other.test/" target="_blank">o</a></body></html>' },
            '/doc.pdf': { headers: { 'content-type': 'application/pdf', 'x-robots-tag': 'noindex' }, body: '%PDF' },
            '/canon': html('c'), '/hdr': html('h'),
        });
        expect(byPath.get('/')).toMatchObject({ titleCount: 2, titleOutsideHead: true, h1Count: 2, h1Second: 'Second', h2: 'x',
            firstHeadingLevel: 2, canonicals: ['/canon'], canonicalHeader: `${base}/hdr`, unsafeBlankCount: 1,
            security: { hsts: true, csp: false } });
        expect(byPath.get('/doc.pdf')).toMatchObject({ fetchStatus: 'non-html', xRobotsTag: 'noindex',
            directives: { all: { noindex: true } }, security: null });
        expect(byPath.get('/doc.pdf')!.indexabilityReasons).toContain('X-Robots-Tag noindex');
        expect(fetched()).toEqual(expect.arrayContaining(['/canon', '/hdr']));
        expect(links.outlinks(sid, `${base}/`, 0, 20).filter((l) => l.type === 'canonical').map((l) => l.toUrl))
            .toEqual([`${base}/canon`, `${base}/hdr`]);
    }, 20_000);

    it('records TTFB for every response and the size of downloaded HTML', async () => {
        const body = '<html><body>é<a href="/r">r</a><a href="/doc.pdf">d</a><a href="/missing">m</a></body></html>';
        const { byPath } = await crawl({
            '/': { body, delayMs: 150 },
            '/r': { status: 301, headers: { location: '/' } },
            '/doc.pdf': { headers: { 'content-type': 'application/pdf' }, body: '%PDF' },
        });
        const home = byPath.get('/')!;
        expect(home.htmlBytes).toBe(Buffer.byteLength(body));
        expect(home.ttfbMs).toBeGreaterThanOrEqual(140);
        expect(home.responseTimeMs).toBeGreaterThanOrEqual(home.ttfbMs!);
        for (const path of ['/r', '/doc.pdf']) {
            expect(byPath.get(path), path).toMatchObject({ ttfbMs: expect.any(Number), htmlBytes: null });
        }
        expect(byPath.get('/missing')).toMatchObject({ statusCode: 404, htmlBytes: expect.any(Number) });
    }, 20_000);

    it('keeps the fetched HTML size when the rendered page is larger', async () => {
        const page = html('x');
        const fake = {
            crashes: 0,
            render: vi.fn(async (input: RenderInput) => ({
                html: input.body.replace('x', 'x'.repeat(5_000)), clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null,
            })),
            close: vi.fn(async () => {}),
        } satisfies RendererLike;
        const { byPath } = await crawl({ '/': page }, { renderJs: true }, { rendererFactory: async () => fake });
        expect(byPath.get('/')!.htmlBytes).toBe(Buffer.byteLength(page.body!));
    }, 20_000);

    it('queues a canonical target from a meta nofollow page, but none of its links', async () => {
        const { fetched } = await crawl({
            '/': html('<a href="/a">a</a>', '<meta name="robots" content="nofollow"><link rel="canonical" href="/c">'),
            '/a': html('a'), '/c': html('c'),
        });
        expect(fetched()).toContain('/c');
        expect(fetched()).not.toContain('/a');
    }, 20_000);

    it('fills the audit fields from the rendered DOM and the fetched response headers', async () => {
        const fake = {
            crashes: 0,
            render: vi.fn(async (input: RenderInput) => ({
                html: input.body.replace('<body>', '<body><h1>One</h1><h1>Two</h1><link rel="canonical" href="/r">'),
                clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null,
            })),
            close: vi.fn(async () => {}),
        } satisfies RendererLike;
        const { byPath, fetched } = await crawl(
            { '/': html('', '', { 'x-robots-tag': 'noarchive', 'content-security-policy': "default-src 'self'" }), '/r': html('r') },
            { renderJs: true }, { rendererFactory: async () => fake });
        expect(byPath.get('/')).toMatchObject({ h1Count: 2, h1Second: 'Two', canonicals: ['/r'], canonicalOutsideHead: true,
            xRobotsTag: 'noarchive', directives: { all: { noarchive: true } }, security: { csp: true } });
        expect(fetched()).toContain('/r');
    }, 20_000);

    it('stores no directives on redirect or error rows', async () => {
        const { byPath } = await crawl({ '/': html('<a href="/r">r</a><a href="/gone">g</a>'),
            '/r': { status: 301, headers: { location: '/', 'x-robots-tag': 'noindex' } }, '/gone': { status: 404, body: 'x' } });
        expect(byPath.get('/r')).toMatchObject({ directives: null, xRobotsTag: '' });
    });
});
