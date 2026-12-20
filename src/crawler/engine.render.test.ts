import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { screenshotsRoot } from '../storage/paths.js';
import { tmpFile } from '../storage/test-helpers.js';
import { requireChromium } from '../test-support/chromium.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks, type EngineTuning } from './engine.js';
import {
    CHROMIUM_MISSING_MESSAGE,
    CHROMIUM_SANDBOX_MESSAGE,
    RenderError,
    Renderer,
    type RenderInput,
    type RenderResult,
    type RendererLike,
} from './renderer.js';
import type { CrawlOptions, PageData } from './types.js';

const TIMEOUT = 60_000;
const RENDER: Partial<CrawlOptions> = {
    requestDelayMs: 0,
    maxConcurrency: 2,
    respectRobotsTxt: false,
    readSitemaps: false,
    renderJs: true,
    renderWaitMs: 2000,
};

/** A page whose content (title, h1, links) only exists once its script has run. */
const scripted = (title: string, links: string[] = []): FixtureRoute => ({
    body: `<html><head></head><body><script>document.title=${JSON.stringify(title)};document.body.innerHTML=${JSON.stringify(
        `<h1>${title}</h1>${links.map((l) => `<a href="${l}">${l}</a>`).join('')}`,
    )}</script></body></html>`,
});
const plain = (title: string, links: string[] = [], head = '') => ({
    body: `<html><head><title>${title}</title>${head}</head><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`,
});

function callbacks() {
    const errors: Error[] = [];
    const logs: string[] = [];
    const cb: EngineCallbacks = {
        onPagesWritten: vi.fn(),
        onStatsUpdate: vi.fn(),
        onCrawlComplete: vi.fn(),
        onCrawlError: (err) => errors.push(err),
        onLogMessage: (level, message) => logs.push(`${level} ${message}`),
    };
    return { cb, errors, logs };
}

/** A renderer stand-in: `render` echoes the fetched body unless `impl` says otherwise. */
function fakeRenderer(impl?: (input: RenderInput, call: number) => Promise<RenderResult>) {
    let calls = 0;
    const fake = {
        crashes: 0,
        render: vi.fn(async (input: RenderInput) => {
            calls++;
            if (impl) return impl(input, calls);
            return { html: input.body, clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null };
        }),
        close: vi.fn(async () => {}),
    };
    return fake satisfies RendererLike;
}

describe('CrawlEngine with JavaScript rendering', () => {
    beforeAll(requireChromium);

    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    async function setUp(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        const dbPath = tmpFile('crawl.db');
        store = Store.open(dbPath);
        const sid = makeSession(store, `${site.url}/`, { ...RENDER, ...options });
        return { site, sid, dbPath, s: store };
    }

    async function crawl(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}, tuning: EngineTuning = {}) {
        const { site, sid, dbPath, s } = await setUp(routes, options);
        const { cb, errors, logs } = callbacks();
        await new CrawlEngine(s, sid, cb, tuning).start('new');
        const rows = s.pages.window(sid, 0, 1000);
        const byPath = new Map<string, PageData>(rows.map((r) => [new URL(r.url).pathname, r]));
        const hits = (path: string) => site.requests.filter((r) => r.path === path).length;
        return { site, sid, dbPath, rows, byPath, hits, errors, logs, session: s.sessions.get(sid)! };
    }

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const queueStates = (sid: number) =>
        store!.db.prepare('SELECT url, state FROM queue WHERE session_id = ? ORDER BY id').all(sid) as { url: string; state: string }[];

    it('crawls a script-built site from the rendered DOM', async () => {
        const routes = {
            '/': scripted('Home', ['/a', '/b']),
            '/a': scripted('Page A'),
            '/b': scripted('Page B'),
        };
        const { byPath, rows } = await crawl(routes);
        expect(rows).toHaveLength(3);
        expect(byPath.get('/')).toMatchObject({ title: 'Home', h1: 'Home', fetchStatus: 'ok', outlinksCount: 2, statusCode: 200 });
        expect(byPath.get('/a')).toMatchObject({ title: 'Page A', fetchStatus: 'ok', outlinksCount: 0 });
        expect(byPath.get('/b')).toMatchObject({ title: 'Page B', fetchStatus: 'ok' });
        expect(byPath.get('/')!.screenshotPath).toBeNull();
    }, TIMEOUT);

    it('with renderJs off crawls the raw HTML and creates no renderer', async () => {
        const factory = vi.fn(async () => fakeRenderer());
        const { rows } = await crawl({ '/': scripted('Home', ['/a', '/b']) }, { renderJs: false }, { rendererFactory: factory });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ title: '', fetchStatus: 'ok', outlinksCount: 0 });
        expect(factory).not.toHaveBeenCalled();
    }, TIMEOUT);

    it('records a script redirect as a javascript redirect and follows it', async () => {
        const { site, sid, byPath, hits } = await crawl({
            '/': { body: `<html><head><title>start</title></head><body><script>location='/next'</script></body></html>` },
            '/next': plain('next'),
        });
        expect(byPath.get('/')).toMatchObject({ redirectType: 'javascript', redirectUrl: `${site.url}/next`, title: 'start' });
        const edges = store!.links.outlinks(sid, `${site.url}/`, 0, 100);
        expect(edges).toEqual([expect.objectContaining({ toUrl: `${site.url}/next`, type: 'javascript-redirect', isInternal: true })]);
        expect(byPath.get('/next')).toMatchObject({ title: 'next', fetchStatus: 'ok' });
        expect(hits('/next')).toBe(1);
    }, TIMEOUT);

    it('records a script redirect to another host but does not fetch it', async () => {
        const { byPath, rows } = await crawl({
            '/': { body: `<html><head><title>start</title></head><body><script>location='http://other.test/'</script></body></html>` },
        });
        expect(byPath.get('/')).toMatchObject({ redirectType: 'javascript', redirectUrl: 'http://other.test/' });
        expect(rows).toHaveLength(1);
    }, TIMEOUT);

    it('strips credentials from a script redirect target', async () => {
        const { site, sid, byPath } = await setUpAndCrawlCredentials();
        const host = new URL(site.url).host;
        expect(byPath.get('/')).toMatchObject({ redirectType: 'javascript', redirectUrl: `http://${host}/next` });
        const edges = store!.links.outlinks(sid, `${site.url}/`, 0, 100);
        expect(edges.map((e) => e.toUrl)).toEqual([`http://${host}/next`]);
        const queued = queueStates(sid).map((q) => q.url);
        expect(queued).toContain(`http://${host}/next`);
        expect(JSON.stringify(queued)).not.toContain('user:pass');
        expect(JSON.stringify(store!.db.prepare('SELECT request_json FROM queue WHERE session_id = ?').all(sid))).not.toContain('user:pass');
    }, TIMEOUT);

    async function setUpAndCrawlCredentials() {
        const site = await startFixtureSite({ '/next': plain('next') });
        sites.push(site);
        const host = new URL(site.url).host;
        // The redirect target needs the site's port, so the start page's body is swapped in at render time
        // (the real renderer and Chromium still run it).
        const { cb } = callbacks();
        store = Store.open(tmpFile('crawl.db'));
        const sid = makeSession(store, `${site.url}/`, RENDER);
        const body = `<html><head><title>start</title></head><body><script>location.href='http://user:pass@${host}/next'</script></body></html>`;
        await new CrawlEngine(store, sid, cb, {
            rendererFactory: async (opts) => {
                const r = await Renderer.launch(opts);
                const render = r.render.bind(r);
                r.render = (input) => render(new URL(input.url).pathname === '/' ? { ...input, body } : input);
                return r;
            },
        }).start('new');
        const rows = store.pages.window(sid, 0, 1000);
        return { site, sid, byPath: new Map<string, PageData>(rows.map((r) => [new URL(r.url).pathname, r])) };
    }

    it('stores a reported script redirect without credentials, and ignores a non-http one', async () => {
        const fake = fakeRenderer(async (input) => ({
            html: input.body,
            clientRedirect: new URL(input.url).pathname === '/' ? 'http://user:pass@example.test/x' : 'data:text/html,hi',
            screenshot: null,
            screenshotError: null,
            accessibility: null,
            accessibilityError: null,
        }));
        const { sid, site, byPath } = await crawl({ '/': plain('home', ['/b']), '/b': plain('b') }, {}, { rendererFactory: async () => fake });
        expect(byPath.get('/')).toMatchObject({ redirectType: 'javascript', redirectUrl: 'http://example.test/x' });
        expect(store!.links.outlinks(sid, `${site.url}/`, 0, 100).filter((l) => l.type === 'javascript-redirect').map((l) => l.toUrl))
            .toEqual(['http://example.test/x']);
        expect(byPath.get('/b')).toMatchObject({ redirectType: null, redirectUrl: null, fetchStatus: 'ok' });
        expect(store!.links.outlinks(sid, `${site.url}/b`, 0, 100)).toEqual([]);
    }, TIMEOUT);

    it('lets a meta refresh in the rendered DOM win over a script redirect', async () => {
        const { site, sid, byPath } = await crawl({
            '/': plain('start', [], `<meta http-equiv="refresh" content="30;url=/m"><script>location.href='/j'</script>`),
            '/m': plain('m'),
            '/j': plain('j'),
        });
        expect(byPath.get('/')).toMatchObject({ redirectType: 'meta-refresh', redirectUrl: `${site.url}/m` });
        const types = store!.links.outlinks(sid, `${site.url}/`, 0, 100).map((l) => l.type);
        expect(types).toEqual(['meta-refresh']);
        expect(byPath.has('/j')).toBe(false);
    }, TIMEOUT);

    it('records a render-error row from the raw HTML after the retries', async () => {
        const fake = fakeRenderer(async () => {
            throw new RenderError('page', 'navigation timed out');
        });
        const { byPath, rows, logs } = await crawl(
            { '/': plain('raw title', ['/x']), '/x': plain('x') },
            {},
            { rendererFactory: async () => fake, maxRequestRetries: 2 },
        );
        const home = byPath.get('/')!;
        expect(home).toMatchObject({ fetchStatus: 'render-error', isIndexable: false, title: 'raw title', statusCode: 200 });
        expect(home.errorMessage).toMatch(/^render failed: /);
        expect(home.indexabilityReasons).toContain('render failed');
        // The raw links were queued (and /x failed to render too).
        expect(byPath.get('/x')).toMatchObject({ fetchStatus: 'render-error', title: 'x' });
        expect(rows).toHaveLength(2);
        expect(fake.render.mock.calls.filter(([input]) => new URL(input.url).pathname === '/')).toHaveLength(3);
        expect(logs.some((l) => l.startsWith('WARNING') && l.includes('render failed'))).toBe(true);
    }, TIMEOUT);

    it('requeues a page whose render crashed without using a retry', async () => {
        const fake = fakeRenderer(async (input, call) => {
            if (call === 1) {
                fake.crashes = 1;
                throw new RenderError('crash', 'browser crashed');
            }
            return { html: input.body, clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null };
        });
        const { byPath, rows, errors } = await crawl({ '/': plain('home') }, {}, { rendererFactory: async () => fake, maxRequestRetries: 0 });
        expect(rows).toHaveLength(1);
        expect(byPath.get('/')).toMatchObject({ fetchStatus: 'ok', title: 'home' });
        expect(fake.render).toHaveBeenCalledTimes(2);
        expect(errors).toEqual([]);
    }, TIMEOUT);

    it('stops the crawl, resumable, after a second crash', async () => {
        const fake = fakeRenderer(async () => {
            fake.crashes++;
            throw new RenderError('crash', 'browser crashed');
        });
        const { sid, rows, errors, session } = await crawl({ '/': plain('home') }, {}, { rendererFactory: async () => fake });
        expect(errors.map((e) => e.message)).toEqual(['Chromium crashed twice; the crawl was stopped']);
        expect(session).toMatchObject({ status: 'stopped', ownerPid: null });
        expect(rows).toHaveLength(0);
        expect(queueStates(sid).map((q) => q.state)).toEqual(['pending']);
        expect(fake.close).toHaveBeenCalledTimes(1);
    }, TIMEOUT);

    it('does not start when Chromium is missing', async () => {
        const { site, sid, s } = await setUp({ '/': plain('home') });
        const { cb, errors } = callbacks();
        await new CrawlEngine(s, sid, cb, {
            rendererFactory: async () => {
                throw new Error(CHROMIUM_MISSING_MESSAGE);
            },
        }).start('new');
        expect(errors.map((e) => e.message)).toEqual([CHROMIUM_MISSING_MESSAGE]);
        expect(s.sessions.get(sid)).toMatchObject({ status: 'stopped', ownerPid: null, heartbeatAt: null });
        expect(s.pages.count(sid)).toBe(0);
        expect(site.requests).toEqual([]);
    }, TIMEOUT);

    it('does not start when Chromium cannot start its sandbox: stopped, unlocked, error shown', async () => {
        const { site, sid, s } = await setUp({ '/': plain('home') });
        const { cb, errors, logs } = callbacks();
        await new CrawlEngine(s, sid, cb, {
            rendererFactory: async () => {
                throw new Error(CHROMIUM_SANDBOX_MESSAGE);
            },
        }).start('new');
        expect(errors.map((e) => e.message)).toEqual([CHROMIUM_SANDBOX_MESSAGE]);
        expect(logs).toContain(`ERROR ${CHROMIUM_SANDBOX_MESSAGE}`);
        expect(s.sessions.get(sid)).toMatchObject({ status: 'stopped', ownerPid: null, heartbeatAt: null });
        expect(s.pages.count(sid)).toBe(0);
        expect(site.requests).toEqual([]);
        expect(cb.onCrawlComplete).toHaveBeenCalledTimes(1);
    }, TIMEOUT);

    it('records the page without a screenshot, with a warning, when the screenshot failed', async () => {
        const fake = fakeRenderer(async (input) => ({ html: input.body, clientRedirect: null, screenshot: null, screenshotError: 'Timeout 30000ms exceeded', accessibility: null, accessibilityError: null }));
        const { byPath, logs } = await crawl({ '/': plain('home') }, { screenshots: 'viewport' }, { rendererFactory: async () => fake });
        expect(byPath.get('/')).toMatchObject({ fetchStatus: 'ok', title: 'home', screenshotPath: null });
        expect(logs.filter((l) => l.startsWith('WARNING screenshot failed for ') && l.endsWith(': Timeout 30000ms exceeded'))).toHaveLength(1);
    }, TIMEOUT);

    it('records the page without a screenshot, with a warning, when the screenshot cannot be written', async () => {
        const { sid, dbPath, s } = await setUp({ '/': plain('home') }, { screenshots: 'viewport' });
        // A file where the session's screenshot folder should be: mkdir fails.
        mkdirSync(screenshotsRoot(dbPath), { recursive: true });
        writeFileSync(join(screenshotsRoot(dbPath), String(sid)), 'not a folder');
        const fake = fakeRenderer(async (input) => ({ html: input.body, clientRedirect: null, screenshot: Buffer.from('png'), screenshotError: null, accessibility: null, accessibilityError: null }));
        const { cb, logs } = callbacks();
        await new CrawlEngine(s, sid, cb, { rendererFactory: async () => fake }).start('new');
        expect(s.pages.window(sid, 0, 10)).toEqual([expect.objectContaining({ fetchStatus: 'ok', title: 'home', screenshotPath: null })]);
        expect(logs.filter((l) => l.startsWith('WARNING could not save the screenshot of '))).toHaveLength(1);
    }, TIMEOUT);

    it('does not record a render that finishes as stop() closes the browser; the request stays to crawl', async () => {
        const { sid, s } = await setUp({ '/': plain('home') });
        let release!: () => void;
        const closing = new Promise<void>((resolve) => (release = resolve));
        const fake = fakeRenderer(async (input) => {
            await closing;
            return { html: input.body, clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null };
        });
        // The render completes, successfully, only once the engine closes the browser.
        fake.close = vi.fn(async () => release());
        const { cb } = callbacks();
        const engine = new CrawlEngine(s, sid, cb, { rendererFactory: async () => fake });
        const run = engine.start('new');
        while (fake.render.mock.calls.length === 0) await sleep(5);
        await engine.stop();
        await run;
        await sleep(200);
        // Anything the handler buffered after teardown would be written when the store closes.
        s.buffer.flush();
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(s.pages.count(sid)).toBe(0);
        expect(s.sessions.get(sid)!.stats).toMatchObject({ pagesCrawled: 0 });
        expect(['pending', 'in-progress']).toContain(queueStates(sid)[0]!.state);
    }, TIMEOUT);

    /** A renderer factory that resolves only when `launched()` is called, as a slow Chromium start would. */
    function slowLaunch() {
        let launched!: () => void;
        const gate = new Promise<void>((resolve) => {
            launched = resolve;
        });
        let calls = 0;
        const factory = async () => {
            calls++;
            await gate;
            return fakeRenderer();
        };
        return { factory, launched, called: () => calls > 0 };
    }

    it('a pause while Chromium launches holds the crawl: nothing is fetched and a 429 is not retried in a loop', async () => {
        const { site, sid, s } = await setUp({
            '/': { status: 429, headers: { 'retry-after': '30' } },
        });
        const { cb } = callbacks();
        const launch = slowLaunch();
        const engine = new CrawlEngine(s, sid, cb, { rendererFactory: launch.factory });
        const run = engine.start('new');
        while (!launch.called()) await sleep(5);
        engine.togglePause();
        launch.launched();
        await sleep(1_500);
        // The engine, the session row and the crawler agree: paused, and nothing is fetched.
        expect(engine.isPaused).toBe(true);
        expect(s.sessions.get(sid)!.status).toBe('paused');
        expect(site.requests.filter((r) => r.path === '/')).toHaveLength(0);
        await engine.stop();
        await run;
        expect(site.requests.filter((r) => r.path === '/').length).toBeLessThanOrEqual(1);
    }, TIMEOUT);

    it('a pause while Chromium launches is honoured until resume, then the crawl runs', async () => {
        const { site, sid, s } = await setUp({ '/': plain('home', ['/a']), '/a': plain('a') });
        const { cb } = callbacks();
        const launch = slowLaunch();
        const engine = new CrawlEngine(s, sid, cb, { rendererFactory: launch.factory });
        const run = engine.start('new');
        while (!launch.called()) await sleep(5);
        engine.pause();
        launch.launched();
        await sleep(1_000);
        expect(site.requests).toHaveLength(0);
        expect(s.sessions.get(sid)!.status).toBe('paused');
        engine.resume();
        await run;
        expect(engine.isPaused).toBe(false);
        expect(s.pages.count(sid)).toBe(2);
        expect(s.sessions.get(sid)!.status).toBe('finished');
    }, TIMEOUT);

    it('saves a screenshot per rendered page next to the database', async () => {
        const { sid, dbPath, rows } = await crawl({ '/': scripted('Home', ['/a']), '/a': scripted('A') }, { screenshots: 'viewport' });
        expect(rows).toHaveLength(2);
        for (const row of rows) {
            const sha1 = createHash('sha1').update(row.url).digest('hex');
            expect(row.screenshotPath).toBe(`crawl.screenshots/${sid}/${sha1}.png`);
            expect(existsSync(join(dirname(dbPath), row.screenshotPath!))).toBe(true);
        }
    }, TIMEOUT);

    it('gives every page one row with 3 renders at once and closes the browser once (Review Focus 3)', async () => {
        const pages = ['/p1', '/p2', '/p3', '/p4', '/p5'];
        const routes: Record<string, FixtureRoute> = { '/': scripted('Home', pages) };
        for (const p of pages) routes[p] = scripted(`Page ${p}`);
        let close: ReturnType<typeof vi.fn> | undefined;
        const { rows } = await crawl(routes, { maxConcurrency: 3 }, {
            rendererFactory: async (opts) => {
                const r = await Renderer.launch(opts);
                const real = r.close.bind(r);
                close = vi.fn(real);
                r.close = close as typeof r.close;
                return r;
            },
        });
        expect(rows).toHaveLength(6);
        expect(new Set(rows.map((r) => r.url)).size).toBe(6);
        for (const row of rows) expect(row).toMatchObject({ fetchStatus: 'ok' });
        expect(rows.find((r) => r.url.endsWith('/p3'))).toMatchObject({ title: 'Page /p3' });
        expect(close).toHaveBeenCalledTimes(1);
    }, TIMEOUT);

    it('leaves a page whose render is cut short by stop() unrecorded and pending', async () => {
        const { site, sid, s } = await setUp(
            { '/': { body: `<html><head><title>busy</title></head><body><script>setInterval(() => fetch('/poll'), 100)</script></body></html>` } },
            { renderWaitMs: 20_000 },
        );
        const { cb } = callbacks();
        const engine = new CrawlEngine(s, sid, cb);
        const run = engine.start('new');
        const deadline = Date.now() + 20_000;
        while (!site.requests.some((r) => r.path === '/poll') && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        expect(site.requests.some((r) => r.path === '/poll')).toBe(true);
        const stoppedAt = Date.now();
        await engine.stop();
        await run;
        expect(Date.now() - stoppedAt).toBeLessThan(10_000);
        expect(s.pages.count(sid)).toBe(0);
        expect(queueStates(sid)).toEqual([{ url: `${site.url}/`, state: 'pending' }]);
        expect(s.sessions.get(sid)!.ownerPid).toBeNull();
    }, TIMEOUT);
});
