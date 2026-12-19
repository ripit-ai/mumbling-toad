import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createListSession, prepareRestart } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions } from './types.js';

const html = (body: string): FixtureRoute => ({ body: `<html><head><title>t</title></head><body>${body}</body></html>` });
const FAST: CrawlOptions = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, maxConcurrency: 1, respectRobotsTxt: false };

describe('CrawlEngine list mode', () => {
    const sites: FixtureSite[] = [];
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });

    const cb = (): EngineCallbacks => ({
        onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(),
    });

    /** Two sites (A on 127.0.0.1, B on 127.0.0.2) whose routes are filled once their URLs are known. */
    async function twoSites(routes: (a: string, b: string) => [Record<string, FixtureRoute>, Record<string, FixtureRoute>]) {
        const ta: Record<string, FixtureRoute> = {};
        const tb: Record<string, FixtureRoute> = {};
        const a = await startFixtureSite(ta);
        const b = await startFixtureSite(tb, '127.0.0.2');
        sites.push(a, b);
        const [ra, rb] = routes(a.url, b.url);
        Object.assign(ta, ra);
        Object.assign(tb, rb);
        return { a, b };
    }

    async function crawlList(urls: string[], options: Partial<CrawlOptions> = {}) {
        store = Store.open(tmpFile());
        const session = createListSession(store, urls, 'urls.txt', { ...FAST, ...options });
        await new CrawlEngine(store, session.id, cb()).start('new');
        const rows = store.pages.window(session.id, 0, 1000);
        return { sid: session.id, rows, byUrl: new Map(rows.map((r) => [r.url, r])) };
    }

    const paths = (site: FixtureSite) => site.requests.map((r) => r.path);

    it('crawls exactly the listed URLs in order at depth 0, none of their links, and reads no sitemaps', async () => {
        const { a, b } = await twoSites(() => [
            { '/one': html('<a href="/linked">x</a>'), '/two': html('<a href="/other">y</a>'), '/linked': html('no') },
            { '/three': html('<link rel="canonical" href="/canon">') },
        ]);
        const { rows } = await crawlList([`${a.url}/one`, `${b.url}/three`, `${a.url}/two`]);
        expect(rows.map((r) => r.url)).toEqual([`${a.url}/one`, `${b.url}/three`, `${a.url}/two`]);
        expect(rows.every((r) => r.crawlDepth === 0)).toBe(true);
        expect(paths(a)).toEqual(['/one', '/two']);
        expect(paths(b)).toEqual(['/three']);
    }, 20_000);

    it('follows a listed URL\u2019s redirect chain across hosts to its end, every hop a row', async () => {
        const { a, b } = await twoSites((_a, bu) => [
            { '/old': { status: 301, headers: { location: `${bu}/moved` } } },
            { '/moved': { status: 302, headers: { location: '/gone' } }, '/elsewhere': html('never') },
        ]);
        const { byUrl } = await crawlList([`${a.url}/old`]);
        expect([...byUrl.keys()]).toEqual([`${a.url}/old`, `${b.url}/moved`, `${b.url}/gone`]);
        expect(byUrl.get(`${b.url}/gone`)!.statusCode).toBe(404);
        expect(paths(b)).toEqual(['/moved', '/gone']);
    }, 20_000);

    it('finishes each listed URL’s redirect chain before the next listed URL, so Max Pages cuts the end of the list', async () => {
        const { a } = await twoSites((au) => [
            { '/old': { status: 301, headers: { location: `${au}/new` } }, '/new': html('n'), '/x': html('x'), '/y': html('y') },
            {},
        ]);
        const logs: string[] = [];
        store = Store.open(tmpFile());
        const session = createListSession(store, [`${a.url}/old`, `${a.url}/x`, `${a.url}/y`], 'urls.txt', { ...FAST, maxPages: 2 });
        await new CrawlEngine(store, session.id, { ...cb(), onLogMessage: (l, m) => logs.push(`${l} ${m}`) }).start('new');
        expect(paths(a)).toEqual(['/old', '/new']);
        expect(logs.some((l) => l.startsWith('WARNING The list has 3 URLs but Max Pages is 2'))).toBe(true);
    }, 20_000);

    it('checks the images of listed pages on listed hosts only', async () => {
        const { a, b } = await twoSites((_a, bu) => [
            { '/p': html(`<img src="/i.png" alt="x"><img src="${bu}/far.png" alt="y">`), '/i.png': { headers: { 'content-type': 'image/png' }, body: 'png' } },
            { '/far.png': { headers: { 'content-type': 'image/png' }, body: 'png' } },
        ]);
        await crawlList([`${a.url}/p`]);
        expect(paths(a)).toEqual(['/p', '/i.png']);
        expect(paths(b)).toEqual([]);
    }, 20_000);

    it('records a listed URL disallowed by its host\u2019s robots.txt as blocked', async () => {
        const { a, b } = await twoSites(() => [
            { '/p': html('ok') },
            { '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' }, '/private/x': html('no') },
        ]);
        const { byUrl } = await crawlList([`${a.url}/p`, `${b.url}/private/x`], { respectRobotsTxt: true });
        expect(byUrl.get(`${b.url}/private/x`)!.fetchStatus).toBe('blocked-robots');
        expect(paths(b)).toEqual(['/robots.txt']);
    }, 20_000);

    it('follows robots.txt redirects on a host a list chain reaches, and obeys the rules found', async () => {
        const { a, b } = await twoSites((_a, bu) => [
            { '/old': { status: 301, headers: { location: `${bu}/private/x` } } },
            {
                '/robots.txt': { status: 301, headers: { location: `${bu}/robots-real.txt` } },
                '/robots-real.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' },
                '/private/x': html('no'),
            },
        ]);
        const { byUrl } = await crawlList([`${a.url}/old`], { respectRobotsTxt: true });
        expect(byUrl.get(`${b.url}/private/x`)!.fetchStatus).toBe('blocked-robots');
        expect(paths(b)).not.toContain('/private/x');
    }, 20_000);

    it('ignores include and exclude patterns for listed URLs', async () => {
        const { a } = await twoSites(() => [{ '/x': html('x'), '/y': html('y') }, {}]);
        const { rows } = await crawlList([`${a.url}/x`, `${a.url}/y`], { include: ['/nothing'], exclude: ['/y'] });
        expect(rows).toHaveLength(2);
    }, 20_000);

    it('crawls the same list again on restart, with no duplicate rows', async () => {
        const { a } = await twoSites(() => [{ '/x': html('<a href="/z">z</a>'), '/y': html('y') }, {}]);
        const { sid } = await crawlList([`${a.url}/x`, `${a.url}/y`]);
        prepareRestart(store!, sid);
        await new CrawlEngine(store!, sid, cb()).start('resume');
        expect(store!.pages.window(sid, 0, 100).map((r) => r.url)).toEqual([`${a.url}/x`, `${a.url}/y`]);
        expect(paths(a)).toEqual(['/x', '/y', '/x', '/y']);
    }, 20_000);
});
