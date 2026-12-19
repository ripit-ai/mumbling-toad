import { afterEach, describe, expect, it, vi } from 'vitest';
import { UA_PRESETS } from '../constants.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions, PageData } from './types.js';

const html = (body: string, head = ''): FixtureRoute => ({ body: `<html><head>${head}</head><body>${body}</body></html>` });
const GOOGLEBOT = UA_PRESETS.find((p) => p.id === 'googlebot-desktop')!;

function callbacks(): EngineCallbacks {
    return { onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn() };
}

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

describe('CrawlEngine link graph (F4)', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    async function external(routes: Record<string, FixtureRoute> = {}) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        // Same machine, but another host name: external to a crawl of 127.0.0.1.
        return { site, base: `http://localhost:${new URL(site.url).port}` };
    }

    async function crawl(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions> = {}) {
        const site = await startFixtureSite(routes);
        sites.push(site);
        const base = site.url;
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${base}/`, { ...FAST, ...options });
        await new CrawlEngine(store, sid, callbacks()).start('new');
        const rows = store.pages.window(sid, 0, 1000);
        const byPath = new Map<string, PageData>(rows.map((r) => [new URL(r.url).pathname, r]));
        return { site, base, sid, rows, byPath, links: store.links };
    }

    it('stores every hyperlink edge with its anchor; external edges are never fetched', async () => {
        const ext = await external({ '/out': html('external') });
        const { base, sid, byPath, links } = await crawl({
            '/': html(`<a href="/a">First</a><a href="/a#x"> Second  one </a><a href="${ext.base}/out">Out</a>`),
            '/a': html('a'),
        });
        const ins = links.inlinks(sid, `${base}/a`, 0, 20);
        expect(ins.map((r) => r.anchor).sort()).toEqual(['First', 'Second one']);
        expect(ins.every((r) => r.fromUrl === `${base}/` && r.isInternal)).toBe(true);
        const out = links.outlinks(sid, `${base}/`, 0, 20);
        expect(out).toHaveLength(3);
        expect(out.find((r) => r.toUrl === `${ext.base}/out`)).toMatchObject({ isInternal: false, type: 'hyperlink', anchor: 'Out' });
        expect(byPath.get('/')!.outlinksCount).toBe(3);
        expect(byPath.get('/a')!.outlinksCount).toBe(0);
        expect(ext.site.requests).toHaveLength(0);
        expect(byPath.size).toBe(2);
    }, 20_000);

    it("never fetches an external host's robots.txt and records no row for its disallowed link", async () => {
        const ext = await external({
            '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /' },
            '/blocked': html('blocked'),
        });
        const { sid, rows, links, base } = await crawl(
            {
                '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' },
                '/': html(`<a href="${ext.base}/blocked">ext</a><a href="/private/p">p</a>`),
                '/private/p': html('private'),
            },
            { respectRobotsTxt: true, userAgent: GOOGLEBOT.userAgent, robotsUserAgent: GOOGLEBOT.robotsUserAgent },
        );
        expect(ext.site.requests).toHaveLength(0);
        expect(rows.find((r) => r.url.startsWith(ext.base))).toBeUndefined();
        // Internal robots enforcement still holds after the switch to addRequests.
        expect(rows.find((r) => r.url === `${base}/private/p`)).toMatchObject({ fetchStatus: 'blocked-robots' });
        expect(links.countOutlinks(sid, `${base}/`)).toBe(2);
    }, 20_000);

    it('adds one redirect or meta-refresh edge per row, also to an out-of-scope target', async () => {
        const ext = await external({ '/x': html('x') });
        const { base, sid, byPath, links } = await crawl({
            '/': html('<a href="/r">r</a><a href="/m">m</a><a href="/rx">rx</a>'),
            '/r': { status: 301, headers: { location: '/t' } },
            '/rx': { status: 302, headers: { location: `${ext.base}/x` } },
            '/m': html('<a href="/t">t</a>', '<meta http-equiv="refresh" content="0; url=/t">'),
            '/t': html('t'),
        });
        expect(links.outlinks(sid, `${base}/r`, 0, 20)).toEqual([
            expect.objectContaining({ toUrl: `${base}/t`, type: 'redirect', isInternal: true }),
        ]);
        expect(links.outlinks(sid, `${base}/rx`, 0, 20)).toEqual([
            expect.objectContaining({ toUrl: `${ext.base}/x`, type: 'redirect', isInternal: false }),
        ]);
        const m = links.outlinks(sid, `${base}/m`, 0, 20);
        expect(m.map((r) => r.type)).toEqual(['hyperlink', 'meta-refresh']);
        expect(byPath.get('/m')!.outlinksCount).toBe(1);
        expect(links.countInlinks(sid, `${base}/t`)).toBe(3);
        expect(ext.site.requests).toHaveLength(0);
    }, 20_000);

    it('with Respect meta robots off, enqueues nofollow links, and only links passing the patterns', async () => {
        const { byPath, sid, links, base } = await crawl(
            {
                '/': html('<a href="/nf" rel="nofollow">nf</a><a href="/skip/me">s</a><a href="/canon-only">c</a>', '<link rel="canonical" href="/canon-only">'),
                '/nf': html('nf'),
                '/skip/me': html('skip'),
                '/canon-only': html('c'),
            },
            { exclude: ['/skip/'], respectMetaRobots: false },
        );
        expect(byPath.get('/nf')).toMatchObject({ fetchStatus: 'ok' });
        expect(byPath.has('/skip/me')).toBe(false);
        expect(links.outlinks(sid, `${base}/`, 0, 20).map((r) => r.type)).toEqual(['canonical', 'hyperlink', 'hyperlink', 'hyperlink']);
        expect(byPath.get('/')!.outlinksCount).toBe(3);
    }, 20_000);
});
