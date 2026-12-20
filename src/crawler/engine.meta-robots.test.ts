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

describe('CrawlEngine meta robots', () => {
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

    const nofollowSite = (head: string, headers: Record<string, string> = {}) => ({
        '/': html('<a href="/hub">hub</a>'),
        '/hub': html('<a href="/a">a</a><a href="/b">b</a>', head, headers),
        '/a': html('a'),
        '/b': html('b'),
    });

    it('records but does not crawl the links of a meta nofollow page', async () => {
        const { byPath, links, sid, base, fetched } = await crawl(nofollowSite('<meta name="robots" content="noindex, nofollow">'));
        expect([...byPath.keys()].sort()).toEqual(['/', '/hub']);
        expect(fetched()).not.toContain('/a');
        expect(links.outlinks(sid, `${base}/hub`, 0, 20).map((r) => r.toUrl)).toEqual([`${base}/a`, `${base}/b`]);
        expect(byPath.get('/hub')).toMatchObject({ metaRobots: 'noindex, nofollow', outlinksCount: 2, isIndexable: false });
    }, 20_000);

    it('treats none as nofollow and honours a meta named after our robots token', async () => {
        const none = await crawl(nofollowSite('<meta name="robots" content="none">'));
        expect(none.byPath.has('/a')).toBe(false);
        await Promise.all(sites.splice(0).map((s) => s.close()));
        store?.close();
        const token = await crawl(nofollowSite('<meta name="MumblingToad" content="nofollow">'));
        expect(token.byPath.has('/a')).toBe(false);
        expect(token.byPath.get('/hub')!.metaRobots).toBe('nofollow');
    }, 20_000);

    it("ignores another bot's meta nofollow", async () => {
        const { byPath } = await crawl(nofollowSite('<meta name="googlebot" content="nofollow">'));
        expect(byPath.has('/a')).toBe(true);
        expect(byPath.has('/b')).toBe(true);
    }, 20_000);

    it('crawls the links of a nofollow page with the option off', async () => {
        const { byPath } = await crawl(nofollowSite('<meta name="robots" content="nofollow">'), { respectMetaRobots: false });
        expect([...byPath.keys()].sort()).toEqual(['/', '/a', '/b', '/hub']);
    }, 20_000);

    it('honours X-Robots-Tag nofollow, but not one scoped to another bot', async () => {
        const plain = await crawl(nofollowSite('', { 'x-robots-tag': 'nofollow' }));
        expect([...plain.byPath.keys()].sort()).toEqual(['/', '/hub']);
        await Promise.all(sites.splice(0).map((s) => s.close()));
        store?.close();
        const scoped = await crawl(nofollowSite('', { 'x-robots-tag': 'googlebot: noindex, nofollow' }));
        expect([...scoped.byPath.keys()].sort()).toEqual(['/', '/a', '/b', '/hub']);
        expect(scoped.byPath.get('/hub')!.isIndexable).toBe(true);
    }, 20_000);

    it('does not crawl rel nofollow, sponsored or ugc links; plain links are crawled', async () => {
        const { byPath, links, sid, base } = await crawl({
            '/': html(
                '<a href="/nf" rel="nofollow">nf</a><a href="/sp" rel="Sponsored">sp</a><a href="/ugc" rel="ugc noopener">u</a>' +
                    '<a href="/plain" rel="noopener">p</a><a href="/also">a</a>',
            ),
            '/nf': html('nf'),
            '/sp': html('sp'),
            '/ugc': html('ugc'),
            '/plain': html('plain'),
            '/also': html('also'),
        });
        expect([...byPath.keys()].sort()).toEqual(['/', '/also', '/plain']);
        const out = links.outlinks(sid, `${base}/`, 0, 20);
        expect(out).toHaveLength(5);
        expect(out.find((r) => r.toUrl === `${base}/nf`)).toMatchObject({ nofollow: true });
    }, 20_000);

    it('a plain link to a URL also linked nofollow is still crawled', async () => {
        const { byPath } = await crawl({
            '/': html('<a href="/x" rel="nofollow">nf</a><a href="/x">plain</a>'),
            '/x': html('x'),
        });
        expect(byPath.has('/x')).toBe(true);
    }, 20_000);

    it('still follows a meta refresh on a nofollow page', async () => {
        const { byPath } = await crawl({
            '/': html('<a href="/hidden">h</a>', '<meta name="robots" content="nofollow"><meta http-equiv="refresh" content="0; url=/landing">'),
            '/hidden': html('hidden'),
            '/landing': html('landing'),
        });
        expect(byPath.get('/')).toMatchObject({ redirectType: 'meta-refresh' });
        expect(byPath.get('/landing')).toMatchObject({ fetchStatus: 'ok' });
        expect(byPath.has('/hidden')).toBe(false);
    }, 20_000);

    it('ends after a nofollow start page with a console note', async () => {
        const { rows, logs } = await crawl({
            '/': html('<a href="/a">a</a>', '<meta name="robots" content="nofollow">'),
            '/a': html('a'),
        });
        expect(rows).toHaveLength(1);
        const note = logs.find((l) => /meta robots/i.test(l));
        expect(note).toMatch(/^(WARNING|INFO) /);
        expect(note).toMatch(/nofollow/);
    }, 20_000);

    it('gives no note for a nofollow start page with the option off', async () => {
        const { rows, logs } = await crawl(
            { '/': html('<a href="/a">a</a>', '<meta name="robots" content="nofollow">'), '/a': html('a') },
            { respectMetaRobots: false },
        );
        expect(rows).toHaveLength(2);
        expect(logs.find((l) => /meta robots/i.test(l))).toBeUndefined();
    }, 20_000);

    it("uses the rendered DOM's meta robots when rendering", async () => {
        const renderer = {
            crashes: 0,
            render: vi.fn(async (input: RenderInput) => ({
                // The script adds a nofollow meta: only the rendered DOM has it.
                html: input.url.endsWith('/hub')
                    ? '<html><head><meta name="robots" content="nofollow"></head><body><a href="/a">a</a></body></html>'
                    : input.body,
                clientRedirect: null,
                screenshot: null,
                screenshotError: null, accessibility: null, accessibilityError: null,
            })),
            close: vi.fn(async () => {}),
        } satisfies RendererLike;
        const { byPath } = await crawl(
            { '/': html('<a href="/hub">hub</a>'), '/hub': html('<a href="/a">a</a>'), '/a': html('a') },
            { renderJs: true },
            { rendererFactory: async () => renderer },
        );
        expect(byPath.get('/hub')!.metaRobots).toBe('nofollow');
        expect(byPath.has('/a')).toBe(false);
    }, 20_000);
});
