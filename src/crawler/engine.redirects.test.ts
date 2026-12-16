import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions, CrawlStats, PageData } from './types.js';

const page = (title: string, links: string[] = [], head = '') => ({
    body: `<html><head><title>${title}</title>${head}</head><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`,
});
const redirect = (status: number, location?: string): FixtureRoute => ({
    status,
    headers: location === undefined ? {} : { location },
});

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

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false };

describe('CrawlEngine redirects, meta refresh and error responses (F3)', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    async function crawl(
        routes: Record<string, FixtureRoute | ((req: IncomingMessage) => FixtureRoute)>,
        opts: { startUrl?: (site: FixtureSite) => string; options?: Partial<CrawlOptions> } = {},
    ) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        store = Store.open(tmpFile());
        const sid = makeSession(store, opts.startUrl?.(site) ?? `${site.url}/`, { ...FAST, ...opts.options });
        const { cb, completed } = callbacks();
        await new CrawlEngine(store, sid, cb).start('new');
        const rows = store.pages.window(sid, 0, 1000);
        const byPath = new Map<string, PageData>(rows.map((r) => [new URL(r.url).pathname, r]));
        const hits = (path: string) => site.requests.filter((r) => r.path === path).length;
        return { site, sid, rows, byPath, hits, completed, session: store.sessions.get(sid)! };
    }

    it('records every hop of a 301 → 302 → 200 chain, one level deeper per hop', async () => {
        const { site, byPath } = await crawl({
            '/': page('home', ['/old']),
            '/old': redirect(301, '/mid'),
            '/mid': redirect(302, '/new'),
            '/new': page('new'),
        });
        const old = byPath.get('/old')!;
        expect(old).toMatchObject({ statusCode: 301, fetchStatus: 'redirect', redirectUrl: `${site.url}/mid`, redirectType: '301' });
        expect(byPath.get('/mid')).toMatchObject({ statusCode: 302, fetchStatus: 'redirect', redirectUrl: `${site.url}/new`, redirectType: '302' });
        expect(byPath.get('/new')).toMatchObject({ statusCode: 200, fetchStatus: 'ok', title: 'new', redirectUrl: null });
        expect(byPath.get('/new')!.crawlDepth).toBe(old.crawlDepth + 2);
    }, 20_000);

    it('keeps /a and /a/ apart: the 301 target is fetched (uniqueKey regression)', async () => {
        const { site, byPath, rows } = await crawl({
            '/': page('home', ['/a']),
            '/a': redirect(301, '/a/'),
            '/a/': page('a slash'),
        });
        expect(byPath.get('/a')).toMatchObject({ statusCode: 301, redirectUrl: `${site.url}/a/` });
        expect(rows.find((r) => r.url === `${site.url}/a/`)).toMatchObject({ statusCode: 200, fetchStatus: 'ok' });
    }, 20_000);

    it('terminates on a redirect loop with 2 redirect rows', async () => {
        const started = Date.now();
        const { rows, hits } = await crawl({
            '/': page('home', ['/loop1']),
            '/loop1': redirect(301, '/loop2'),
            '/loop2': redirect(301, '/loop1'),
        });
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(rows.filter((r) => r.fetchStatus === 'redirect')).toHaveLength(2);
        expect(hits('/loop1')).toBe(1);
    }, 20_000);

    it('records an invalid Location as a redirect row with no target and enqueues nothing', async () => {
        const { byPath } = await crawl({
            '/': page('home', ['/bad']),
            '/bad': redirect(301),
        });
        expect(byPath.get('/bad')).toMatchObject({
            fetchStatus: 'redirect', statusCode: 301, redirectUrl: null, errorMessage: 'invalid Location header',
        });
        expect(byPath.size).toBe(2);
    }, 20_000);

    it('gives a non-standard 3xx a redirect row with a null type', async () => {
        const { site, byPath } = await crawl({
            '/': page('home', ['/odd']),
            '/odd': redirect(300, '/x'),
            '/x': page('x'),
        });
        expect(byPath.get('/odd')).toMatchObject({ fetchStatus: 'redirect', redirectUrl: `${site.url}/x`, redirectType: null });
        expect(byPath.get('/x')).toMatchObject({ fetchStatus: 'ok' });
    }, 20_000);

    it('retries a 500 twice, then records an http-error row', async () => {
        const { byPath, hits, completed } = await crawl({
            '/': page('home', ['/to500']),
            '/to500': redirect(301, '/500'),
            '/500': { status: 500, body: '<html><title>err</title></html>' },
        });
        expect(byPath.get('/500')).toMatchObject({ fetchStatus: 'http-error', statusCode: 500, title: '' });
        expect(hits('/500')).toBe(3);
        expect(completed[0]!.errors).toBe(1);
    }, 20_000);

    it('retries a 429 (Retry-After 0), then records an http-error row', async () => {
        const { byPath, hits } = await crawl({
            '/': page('home', ['/busy']),
            '/busy': { status: 429, headers: { 'retry-after': '0' } },
        });
        expect(byPath.get('/busy')).toMatchObject({ fetchStatus: 'http-error', statusCode: 429 });
        expect(hits('/busy')).toBe(3);
    }, 20_000);

    it('records a 404 PDF as non-html with its status and original content type', async () => {
        const { byPath } = await crawl({
            '/': page('home', ['/doc.pdf']),
            '/doc.pdf': { status: 404, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.4' },
        });
        expect(byPath.get('/doc.pdf')).toMatchObject({
            fetchStatus: 'non-html', statusCode: 404, contentType: 'application/pdf',
        });
    }, 20_000);

    it('records 401 and 403 pages as http-error rows', async () => {
        const { byPath, hits } = await crawl({
            '/': page('home', ['/401', '/403']),
            '/401': { status: 401, body: '<html><title>no</title></html>' },
            '/403': { status: 403, body: '<html><title>no</title></html>' },
        });
        expect(byPath.get('/401')).toMatchObject({ fetchStatus: 'http-error', statusCode: 401 });
        expect(byPath.get('/403')).toMatchObject({ fetchStatus: 'http-error', statusCode: 403 });
        expect(hits('/401')).toBe(1);
        expect(hits('/403')).toBe(1);
    }, 20_000);

    it('records a meta refresh and follows its target', async () => {
        const { site, byPath } = await crawl({
            '/': page('home', ['/refresh']),
            '/refresh': page('refresh', [], `<meta http-equiv="refresh" content="0; url='/landing'">`),
            '/landing': page('landing'),
        });
        const refresh = byPath.get('/refresh')!;
        expect(refresh).toMatchObject({
            fetchStatus: 'ok', statusCode: 200, redirectType: 'meta-refresh', redirectUrl: `${site.url}/landing`,
        });
        expect(byPath.get('/landing')!.crawlDepth).toBe(refresh.crawlDepth + 1);
    }, 20_000);

    it('adopts the start URL redirect host as the scope host', async () => {
        let port = '';
        const { session, byPath, hits } = await crawl(
            {
                '/': (req) =>
                    req.headers.host?.startsWith('localhost')
                        ? redirect(301, `http://127.0.0.1:${port}/`)
                        : page('home', ['/linked']),
                '/linked': page('linked'),
            },
            {
                startUrl: (site) => {
                    port = new URL(site.url).port;
                    return `http://localhost:${port}/`;
                },
            },
        );
        expect(session.scopeHost).toBe('127.0.0.1');
        expect(byPath.get('/linked')).toMatchObject({ fetchStatus: 'ok' });
        expect(hits('/linked')).toBe(1);
    }, 20_000);

    it('records an external redirect or meta refresh target from a non-start page, but never fetches it', async () => {
        const external = await startFixtureSite({ '/x': page('external'), '/y': page('external') });
        sites.push(external);
        const extBase = `http://localhost:${new URL(external.url).port}`;
        const { byPath, session } = await crawl({
            '/': page('home', ['/ext', '/ext-refresh']),
            '/ext': redirect(301, `${extBase}/x`),
            '/ext-refresh': page('r', [], `<meta http-equiv="refresh" content="0; url=${extBase}/y">`),
        });
        expect(byPath.get('/ext')).toMatchObject({ fetchStatus: 'redirect', redirectUrl: `${extBase}/x` });
        expect(byPath.get('/ext-refresh')).toMatchObject({ redirectType: 'meta-refresh', redirectUrl: `${extBase}/y` });
        expect(external.requests).toHaveLength(0);
        expect(session.scopeHost).toBeNull();
        expect(byPath.size).toBe(3);
    }, 20_000);

    it('does not follow a redirect target excluded by a pattern', async () => {
        const { hits, byPath } = await crawl(
            {
                '/': page('home', ['/r']),
                '/r': redirect(301, '/private/p'),
                '/private/p': page('private'),
            },
            { options: { exclude: ['/private/'] } },
        );
        expect(byPath.get('/r')).toMatchObject({ fetchStatus: 'redirect' });
        expect(hits('/private/p')).toBe(0);
    }, 20_000);
});
