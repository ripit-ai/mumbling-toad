import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpDir, tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { failOnMatched, formatProgress, runHeadless, type HeadlessJob } from './run.js';

const html = (body: string): FixtureRoute => ({ body: `<html><head><title>A reasonable title for this page</title></head><body>${body}</body></html>` });
const OPTIONS = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

describe('runHeadless', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;
    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
        site = undefined;
    });

    async function setup(routes: Record<string, FixtureRoute>, before?: (store: Store, startUrl: string) => void) {
        site = await startFixtureSite(routes);
        store = Store.open(tmpFile());
        before?.(store, `${site.url}/`);
        const session = createSession(store, `${site.url}/`, OPTIONS);
        const out: string[] = [];
        const err: string[] = [];
        const dir = tmpDir();
        const job = (over: Partial<HeadlessJob> = {}): HeadlessJob => ({
            store: store!, sessionId: session.id, mode: 'new', exports: [], outputDir: dir, failOn: null,
            stdout: (l) => out.push(l), stderr: (l) => err.push(l), signal: new AbortController().signal, ...over,
        });
        return { id: session.id, out, err, dir, job };
    }

    it('crawls, prints a summary, writes the chosen exports and exits 0', async () => {
        const { id, out, dir, job } = await setup({ '/': html('<a href="/a">a</a>'), '/a': html('a') });
        expect(await runHeadless(job({ exports: ['pages', 'issues'] }))).toBe(0);
        expect(out[0]).toBe(`Session ${id} finished: 2 pages`);
        expect(out[1]).toBe('Status: 2xx 2 · 3xx 0 · 4xx 0 · 5xx 0 · no response 0');
        expect(out[2]).toMatch(/^Issues: high \d+ · medium \d+ · low \d+$/);
        const files = readdirSync(dir);
        expect(files.filter((f) => f.endsWith('.csv') && !f.endsWith('-issues.csv'))).toHaveLength(1);
        expect(files.filter((f) => f.endsWith('.json'))).toHaveLength(1);
        expect(files.filter((f) => f.endsWith('-issues.csv'))).toHaveLength(1);
        for (const f of files) expect(out).toContain(`Exported ${join(dir, f)}`);
        expect(store!.sessions.get(id)!.status).toBe('finished');
    }, 30_000);

    it('says how many URLs Max Pages left uncrawled', async () => {
        const { id, out, job } = await setup({ '/': html('<a href="/a">a</a><a href="/b">b</a>'), '/a': html('a'), '/b': html('b') });
        store!.sessions.update(id, { options: { ...OPTIONS, maxPages: 1 } });
        expect(await runHeadless(job())).toBe(0);
        expect(out).toContain(`Not crawled: 2 queued URLs (Max Pages reached; continue with --resume ${id} --max-pages <more>)`);
    }, 30_000);

    /** An earlier finished session of the same site with one page, /, that has no issue of type issue. */
    const baseline = (st: Store, startUrl: string) => {
        const id = makeSession(st, startUrl, OPTIONS);
        st.pages.upsert(id, makeNewPage(startUrl, { title: 'A reasonable title for this page', wordCount: 500 }));
        st.pages.upsert(id, makeNewPage(`${startUrl}old`, { title: 'A reasonable title for this page', wordCount: 500 }));
        st.sessions.update(id, { status: 'finished' });
    };

    it('compares with the previous session, and --fail-on-new high exits 2 on a new 404', async () => {
        const { out, dir, job } = await setup({ '/': html('<a href="/gone">gone</a>') }, baseline);
        expect(await runHeadless(job({ compareWith: 'previous', failOnNew: 'high', exports: ['compare'] }))).toBe(2);
        expect(out).toContainEqual(expect.stringMatching(/^Compared with session 1: 1 added · 1 removed · \d+ changed · \d+ new issues · \d+ fixed$/));
        expect(readdirSync(dir).filter((f) => f.endsWith('-compare.csv'))).toHaveLength(1);
    }, 30_000);

    it('warns when the baseline is not a finished, analysed crawl', async () => {
        const { err, job } = await setup({ '/': html('x') }, baseline);
        await runHeadless(job({ compareWith: 'previous' }));
        expect(err).toContain('warning: session 1 is not a finished, analysed crawl: issues it lacks count as new');
    }, 30_000);

    it('exits 0 with --fail-on-new when nothing new reaches the priority', async () => {
        const { job } = await setup({ '/': html('<a href="/old">old</a>'), '/old': html('old') }, baseline);
        expect(await runHeadless(job({ compareWith: 'previous', failOnNew: 'high' }))).toBe(0);
    }, 30_000);

    it('warns and carries on when there is no earlier session to compare with', async () => {
        const { out, err, job } = await setup({ '/': html('x') });
        expect(await runHeadless(job({ compareWith: 'previous', failOnNew: 'low', exports: ['compare'] }))).toBe(0);
        expect(err).toContain('No earlier session to compare with');
        expect(out.some((l) => l.startsWith('Compared with'))).toBe(false);
    }, 30_000);

    it('exits 2 when --fail-on finds an issue at or above its priority', async () => {
        const { job, id } = await setup({ '/': html('<a href="/gone">gone</a>') });
        expect(await runHeadless(job({ failOn: 'high' }))).toBe(2);
        expect(failOnMatched(store!, id, 'high')).toBe(true);
        expect(store!.issues.counts(id).get('links-to-broken')).toBe(1);
    }, 30_000);

    it('exits 130 and leaves the session stopped (resumable) when interrupted', async () => {
        const stop = new AbortController();
        const { id, err, dir, job } = await setup({ '/': html('<a href="/slow">s</a>'), '/slow': { ...html('s'), delayMs: 5_000 } });
        const running = runHeadless(job({ signal: stop.signal, exports: ['pages'] }));
        while (!site!.requests.some((r) => r.path === '/slow')) await new Promise((r) => setTimeout(r, 20));
        stop.abort();
        expect(await running).toBe(130);
        expect(store!.sessions.get(id)!.status).toBe('stopped');
        expect(err).toContain(`Stopped: resume with --resume ${id}`);
        expect(readdirSync(dir)).toEqual([]);
    }, 30_000);

    it('only exports in export-only mode', async () => {
        const { dir, job } = await setup({ '/': html('x') });
        await runHeadless(job());
        const before = site!.requests.length;
        expect(await runHeadless(job({ mode: 'export-only', exports: ['issues-summary'] }))).toBe(0);
        expect(site!.requests.length).toBe(before);
        expect(readdirSync(dir).some((f) => f.endsWith('.md'))).toBe(true);
    }, 30_000);

    it('writes a progress line to stderr while crawling', async () => {
        const { err, job } = await setup({ '/': html('<a href="/slow">s</a>'), '/slow': { ...html('s'), delayMs: 300 } });
        await runHeadless(job({ progressIntervalMs: 50 }));
        expect(err.some((l) => /^pages \d+ · queued \d+ · errors \d+ · \d+\/s$/.test(l))).toBe(true);
    }, 30_000);
});

describe('formatProgress', () => {
    it('formats counts with thousands separators', () => {
        expect(formatProgress({ pages: 1812, queued: 4120, errors: 3, perSecond: 14.4 })).toBe('pages 1,812 · queued 4,120 · errors 3 · 14/s');
        expect(formatProgress({ pages: 1, queued: 0, errors: 0, perSecond: 1, throttled: true })).toBe('pages 1 · queued 0 · errors 0 · 1/s · throttled');
    });

    it('strips control characters from a stored status: the database may come from someone else', async () => {
        const store = Store.open(tmpFile());
        try {
            const sid = makeSession(store);
            store.db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run('done\u001b]0;pwned\u0007', sid);
            const out: string[] = [];
            await runHeadless({
                store, sessionId: sid, mode: 'export-only', exports: [], outputDir: '.', failOn: null,
                stdout: (l) => out.push(l), stderr: () => {}, signal: new AbortController().signal,
            });
            expect(out[0]).toBe(`Session ${sid} done\ufffd]0;pwned\ufffd: 0 pages`);
        } finally {
            store.close();
        }
    });
});
