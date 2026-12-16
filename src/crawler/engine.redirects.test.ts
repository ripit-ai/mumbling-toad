import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { getChainFor } from '../analysis/redirect-chains.js';
import { CrawlEngine, type EngineCallbacks, type EngineTuning } from './engine.js';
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
        opts: {
            startUrl?: (site: FixtureSite) => string;
            options?: Partial<CrawlOptions>;
            tuning?: EngineTuning;
        } = {},
    ) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        store = Store.open(tmpFile());
        const sid = makeSession(store, opts.startUrl?.(site) ?? `${site.url}/`, { ...FAST, ...opts.options });
        const { cb, completed } = callbacks();
        await new CrawlEngine(store, sid, cb, opts.tuning).start('new');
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

    it('runs the analyses after a natural finish, before onCrawlComplete (F5, Review Focus 1)', async () => {
        const site = await startFixtureSite({
            '/': page('home', ['/old', '/loop1', '/new']),
            '/old': redirect(301, '/mid'),
            '/mid': redirect(302, '/new'),
            '/new': page('new', ['/']),
            '/loop1': redirect(301, '/loop2'),
            '/loop2': redirect(301, '/loop1'),
        });
        sites.push(site);
        store = Store.open(tmpFile());
        const s = store;
        const sid = makeSession(s, `${site.url}/`, FAST);
        const atComplete: { status: string | null; chains: number }[] = [];
        const progress: number[] = [];
        const cb: EngineCallbacks = {
            ...callbacks().cb,
            onAnalysisProgress: (p) => progress.push(p.index),
            onCrawlComplete: () => {
                const chains = (s.db.prepare('SELECT COUNT(*) AS n FROM redirect_chains WHERE session_id = ?').get(sid) as { n: number }).n;
                atComplete.push({ status: s.sessions.get(sid)!.analysisStatus, chains });
            },
        };
        await new CrawlEngine(s, sid, cb).start('new');
        expect(atComplete).toEqual([{ status: 'done', chains: 2 }]);
        expect(progress).toContain(2);
        expect(getChainFor(s, sid, `${site.url}/old`)).toMatchObject({
            finalUrl: `${site.url}/new`, hops: 2, finalStatusCode: 200, hasTemporary: true, isLoop: false,
        });
        expect(getChainFor(s, sid, `${site.url}/loop1`)).toMatchObject({ isLoop: true, hops: 2, startUrl: `${site.url}/loop1` });
        expect(s.pages.getByUrl(sid, `${site.url}/new`)).toMatchObject({ inlinksCount: 1, uniqueInlinksCount: 1 });
        expect(s.sessions.get(sid)).toMatchObject({ status: 'finished', ownerPid: null });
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

    // --- fix round 1 ---------------------------------------------------------------------------

    it('waits out a Retry-After longer than the request handler timeout, then retries', async () => {
        const { byPath, hits, site } = await crawl(
            {
                '/': page('home', ['/slow429']),
                '/slow429': { status: 429, headers: { 'retry-after': '2' } },
            },
            { tuning: { requestHandlerTimeoutSecs: 1, maxRequestRetries: 1 } },
        );
        expect(byPath.get('/slow429')).toMatchObject({ fetchStatus: 'http-error', statusCode: 429, errorMessage: null });
        expect(hits('/slow429')).toBe(2);
        const times = site.requests.filter((r) => r.path === '/slow429').map((r) => r.at!);
        expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(1_900);
    }, 20_000);

    it('pause() cuts a Retry-After wait short; the request is fetched again after resume', async () => {
        let busyHits = 0;
        const site = await startFixtureSite({
            '/': page('home', ['/busy']),
            '/busy': () => (++busyHits === 1 ? { status: 429, headers: { 'retry-after': '60' } } : page('busy ok')),
        });
        sites.push(site);
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const engine = new CrawlEngine(store, sid, callbacks().cb);
        const started = Date.now();
        const done = engine.start('new');
        while (busyHits === 0) await new Promise((r) => setTimeout(r, 20));
        await new Promise((r) => setTimeout(r, 200)); // the handler is now sleeping
        engine.pause();
        await new Promise((r) => setTimeout(r, 300));
        engine.resume();
        await done;
        expect(Date.now() - started).toBeLessThan(10_000);
        const row = store.pages.window(sid, 0, 10).find((r) => r.url === `${site.url}/busy`);
        expect(row).toMatchObject({ fetchStatus: 'ok', statusCode: 200, title: 'busy ok' });
    }, 20_000);

    it('keeps the session cookie across many 5xx retries', async () => {
        const { site } = await crawl(
            {
                '/': { headers: { 'set-cookie': 'sid=abc; Path=/' }, ...page('home', ['/e1', '/e2', '/e3', '/check']) },
                '/e1': { status: 500 },
                '/e2': { status: 502 },
                '/e3': { status: 503 },
                '/check': page('check'),
            },
            { options: { maxConcurrency: 1 } },
        );
        const check = site.requests.find((r) => r.path === '/check');
        expect(site.requests.filter((r) => r.path.startsWith('/e'))).toHaveLength(9);
        expect(check?.headers['cookie']).toContain('sid=abc');
    }, 20_000);

    it('rejects a javascript: Location: no target, error recorded, nothing enqueued', async () => {
        const { byPath } = await crawl({
            '/': page('home', ['/js']),
            '/js': redirect(302, 'javascript:alert(1)'),
        });
        expect(byPath.get('/js')).toMatchObject({
            fetchStatus: 'redirect', redirectUrl: null, errorMessage: 'invalid Location header',
        });
        expect(byPath.size).toBe(2);
    }, 20_000);

    it('strips credentials from a redirect target before storing and queueing it', async () => {
        let port = '';
        const { byPath, site } = await crawl(
            {
                '/': page('home', ['/cred']),
                '/cred': () => redirect(301, `http://u:p@127.0.0.1:${port}/x`),
                '/x': page('x'),
            },
            { startUrl: (s) => ((port = new URL(s.url).port), `${s.url}/`) },
        );
        expect(byPath.get('/cred')!.redirectUrl).toBe(`${site.url}/x`);
        expect(byPath.get('/x')).toMatchObject({ url: `${site.url}/x`, fetchStatus: 'ok' });
        const x = site.requests.find((r) => r.path === '/x');
        expect(x?.headers['authorization']).toBeUndefined();
    }, 20_000);

    it('applies exclude patterns to a start-chain redirect target (not fetched, host not adopted)', async () => {
        let port = '';
        const { session, byPath, hits } = await crawl(
            {
                '/': (req) =>
                    req.headers.host?.startsWith('localhost')
                        ? redirect(301, `http://127.0.0.1:${port}/private/home`)
                        : page('home'),
                '/private/home': page('private home'),
            },
            {
                startUrl: (s) => ((port = new URL(s.url).port), `http://localhost:${port}/`),
                options: { exclude: ['/private/'] },
            },
        );
        expect(byPath.get('/')).toMatchObject({ fetchStatus: 'redirect', redirectUrl: `http://127.0.0.1:${port}/private/home` });
        expect(hits('/private/home')).toBe(0);
        expect(session.scopeHost).toBeNull();
    }, 20_000);

    // --- final review (I1): include patterns never apply to the start URL's redirect chain -------

    it('follows the start URL redirect to another host even when include patterns do not match it', async () => {
        let port = '';
        const { session, byPath, hits } = await crawl(
            {
                '/': (req) =>
                    req.headers.host?.startsWith('localhost')
                        ? redirect(301, `http://127.0.0.1:${port}/`)
                        : page('home', ['/blog/a', '/shop']),
                '/blog/a': page('blog a'),
                '/shop': page('shop'),
            },
            {
                startUrl: (s) => ((port = new URL(s.url).port), `http://localhost:${port}/`),
                options: { include: ['/blog/'] },
            },
        );
        expect(session.scopeHost).toBe('127.0.0.1');
        expect(hits('/')).toBe(2); // localhost, then 127.0.0.1
        expect(byPath.get('/blog/a')).toMatchObject({ fetchStatus: 'ok' });
        expect(hits('/shop')).toBe(0);
    }, 20_000);

    it('follows a multi-host start chain past include patterns, then crawls only included links', async () => {
        const second = await startFixtureSite({
            '/': page('second home', ['/blog/x', '/about']),
            '/blog/x': page('blog x'),
            '/about': page('about'),
        }, '127.0.0.2');
        sites.push(second);
        let port = '';
        const { session, site } = await crawl(
            {
                '/': (req) =>
                    req.headers.host?.startsWith('localhost')
                        ? redirect(301, `http://127.0.0.1:${port}/hop`)
                        : page('wrong'),
                '/hop': redirect(302, `${second.url}/`),
            },
            {
                startUrl: (s) => ((port = new URL(s.url).port), `http://localhost:${port}/`),
                options: { include: ['/blog/'] },
            },
        );
        expect(site.requests.map((r) => r.path)).toEqual(['/', '/hop']);
        expect(second.requests.map((r) => r.path).sort()).toEqual(['/', '/blog/x']);
        expect(session.scopeHost).toBe('127.0.0.2');
    }, 20_000);

    it('extracts a 200 response with no Content-Type as HTML', async () => {
        const { byPath } = await crawl({
            '/': page('home', ['/plain']),
            '/plain': { headers: { 'content-type': null }, ...page('no type') },
        });
        expect(byPath.get('/plain')).toMatchObject({ fetchStatus: 'ok', statusCode: 200, title: 'no type', contentType: '' });
    }, 20_000);
});
