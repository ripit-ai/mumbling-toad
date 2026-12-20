import { CheerioCrawler } from 'crawlee';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rebuildStats } from '../storage/stats.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions, CrawlStats } from './types.js';

function linkedSite(n: number): Record<string, FixtureRoute> {
    const routes: Record<string, FixtureRoute> = {};
    for (let i = 1; i <= n; i++) {
        const next = i < n ? `<a href="/p${i + 1}">next</a>` : '';
        routes[i === 1 ? '/' : `/p${i}`] = {
            body: `<html><head><title>P${i}</title></head><body><h1>H${i}</h1>${next}</body></html>`,
        };
    }
    // The start page links to /p2; make /p2.. reachable from it.
    return routes;
}

function callbacks() {
    const written: number[] = [];
    const completed: CrawlStats[] = [];
    const errors: string[] = [];
    const cb: EngineCallbacks = {
        onPagesWritten: (total) => written.push(total),
        onStatsUpdate: vi.fn(),
        onCrawlComplete: (stats) => completed.push(stats),
        onCrawlError: (err, url) => errors.push(`${url}: ${err.message}`),
    };
    return { cb, written, completed, errors };
}

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 2, readSitemaps: false };

describe('CrawlEngine (SQLite-backed)', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
        site = undefined;
    });

    it('crawls 5 linked pages into 5 ok rows and finishes the session', async () => {
        site = await startFixtureSite(linkedSite(5));
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const { cb, written, completed } = callbacks();
        const count = vi.spyOn(store.pages, 'count');

        await new CrawlEngine(store, sid, cb).start('new');
        // The page total is loaded once and then kept in memory, not re-counted on every flush.
        expect(count.mock.calls.length).toBeLessThanOrEqual(1);

        const rows = store.pages.window(sid, 0, 100);
        expect(rows).toHaveLength(5);
        expect(rows.every((r) => r.fetchStatus === 'ok' && r.statusCode === 200)).toBe(true);
        expect(rows.map((r) => r.title).sort()).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
        expect(rows.find((r) => r.title === 'P1')!.crawlDepth).toBe(0);
        expect(rows.find((r) => r.title === 'P3')!.crawlDepth).toBe(2);

        const session = store.sessions.get(sid)!;
        expect(session.status).toBe('finished');
        expect(session.endedAt).not.toBeNull();
        expect(session.ownerPid).toBeNull();
        expect(session.heartbeatAt).toBeNull();
        expect(session.stats?.pagesCrawled).toBe(5);

        expect(written.at(-1)).toBe(5);
        expect(completed).toHaveLength(1);
        expect(completed[0]!.pagesCrawled).toBe(5);
        // The live count by depth and the one rebuilt from the rows agree.
        expect(completed[0]!.depths).toEqual({ '0': 1, '1': 1, '2': 1, '3': 1, '4': 1 });
        expect(rebuildStats(store, sid, 0).depths).toEqual(completed[0]!.depths);
        // The run's clock stops when it ends, and the saved stats keep where it stopped.
        expect(completed[0]!.endTime).toBeGreaterThanOrEqual(completed[0]!.startTime);
        expect(completed[0]!.startTime).toBeGreaterThan(0);
        expect(session.stats?.endTime).toBe(completed[0]!.endTime);
    }, 20_000);

    it('stops the clock in its stats while paused and restarts it on resume', async () => {
        // A slow page keeps the crawl going while it is paused.
        site = await startFixtureSite({ ...linkedSite(1), '/': { body: '<a href="/slow">s</a>' }, '/slow': { body: 'x', delayMs: 3_000 } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const snapshots: CrawlStats[] = [];
        const { cb } = callbacks();
        const engine = new CrawlEngine(store, sid, { ...cb, onStatsUpdate: (s) => snapshots.push(s) });
        const done = engine.start('new');
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        try {
            while (snapshots.length === 0) await wait(20);
            expect(snapshots.at(-1)!.endTime).toBe(0);
            engine.pause();
            const from = snapshots.length;
            await wait(1_200); // the engine emits stats every 500 ms
            const paused = snapshots.slice(from);
            expect(paused.length).toBeGreaterThanOrEqual(2);
            // Each paused snapshot stops the clock at the same elapsed time.
            const elapsed = paused.map((s) => s.endTime - s.startTime - s.pausedDurationMs);
            for (const s of paused) expect(s.endTime).toBeGreaterThan(0);
            expect(Math.max(...elapsed) - Math.min(...elapsed)).toBeLessThan(50);
            engine.resume();
            await wait(700);
            expect(snapshots.at(-1)!.endTime).toBe(0);
            engine.abort();
            // Stopped mid-run: the saved stats keep where the clock stopped.
            expect(store.sessions.get(sid)!.stats?.endTime).toBeGreaterThan(0);
        } finally {
            engine.abort();
            await done.catch(() => {});
        }
    }, 20_000);

    it('measures response time after the request delay', async () => {
        site = await startFixtureSite({ '/': { body: '<html><head><title>x</title></head></html>' } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { requestDelayMs: 1_000, maxConcurrency: 1 });

        const started = Date.now();
        await new CrawlEngine(store, sid, callbacks().cb).start('new');

        const [row] = store.pages.window(sid, 0, 10);
        expect(row).toBeDefined();
        // The delay ran first, so the response time fits in what is left of the time up to the response. (An absolute
        // limit fails on a busy machine, where the HTTP client alone can take a second to start.)
        const timerSlackMs = 5;
        expect(row!.responseTimeMs).toBeLessThanOrEqual(row!.crawledAt - started - 1_000 + timerSlackMs);
    }, 20_000);

    it('records a timed-out request as a network-error row', async () => {
        site = await startFixtureSite({ '/': { body: 'slow', delayMs: 60_000 } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const { cb, errors } = callbacks();

        await new CrawlEngine(store, sid, cb, { requestHandlerTimeoutSecs: 1, maxRequestRetries: 0 }).start('new');

        const [row] = store.pages.window(sid, 0, 10);
        expect(row).toMatchObject({ fetchStatus: 'network-error', statusCode: null, isIndexable: false });
        expect(row!.errorMessage).toBeTruthy();
        expect(errors).toHaveLength(1);
        expect(store.sessions.get(sid)!.stats?.errors).toBe(1);
    }, 20_000);

    it('resumes with a raised maxPages and ends with no duplicate rows', async () => {
        const routes: Record<string, FixtureRoute> = {
            '/': { body: '<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a><a href="/d">d</a><a href="/e">e</a>' },
        };
        for (const p of ['a', 'b', 'c', 'd', 'e']) routes[`/${p}`] = { body: `<title>${p}</title>` };
        site = await startFixtureSite(routes);
        const path = tmpFile();
        store = Store.open(path);
        const sid = makeSession(store, `${site.url}/`, { ...FAST, maxPages: 2 });

        await new CrawlEngine(store, sid, callbacks().cb).start('new');
        expect(store.pages.count(sid)).toBe(2);
        // Page fetches only: robots.txt is fetched once per run (respectRobotsTxt defaults to true).
        const pageRequests = () => site!.requests.filter((r) => r.path !== '/robots.txt');
        expect(pageRequests()).toHaveLength(2);

        // prepare: raise maxPages via direct repo calls, then resume.
        const session = store.sessions.get(sid)!;
        store.sessions.update(sid, { options: { ...session.options, maxPages: 5 }, status: 'running' });
        const { cb, completed } = callbacks();
        await new CrawlEngine(store, sid, cb).start('resume');

        const rows = store.pages.window(sid, 0, 100);
        expect(rows).toHaveLength(5);
        expect(new Set(rows.map((r) => r.url)).size).toBe(5);
        expect(pageRequests()).toHaveLength(5);
        expect(new Set(pageRequests().map((r) => r.path)).size).toBe(5);
        expect(completed[0]!.pagesCrawled).toBe(5);
        expect(store.sessions.get(sid)!.status).toBe('finished');
    }, 30_000);

    it('abort() flushes, reclaims in-progress requests, marks the session stopped and releases the lock', async () => {
        const routes: Record<string, FixtureRoute> = {
            '/': { body: '<a href="/slow1">1</a><a href="/slow2">2</a>' },
            '/slow1': { body: 'x', delayMs: 60_000 },
            '/slow2': { body: 'x', delayMs: 60_000 },
        };
        site = await startFixtureSite(routes);
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const engine = new CrawlEngine(store, sid, callbacks().cb);
        const run = engine.start('new');

        // Wait until the slow pages are being fetched.
        const deadline = Date.now() + 10_000;
        while (site.requests.filter((r) => r.path.startsWith('/slow')).length < 2 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        engine.abort();

        const session = store.sessions.get(sid)!;
        expect(session.status).toBe('stopped');
        expect(session.ownerPid).toBeNull();
        expect(store.pages.count(sid)).toBe(1); // the start page, flushed
        const states = store.db
            .prepare('SELECT state, COUNT(*) AS n FROM queue WHERE session_id = ? GROUP BY state ORDER BY state')
            .all(sid) as { state: string; n: number }[];
        expect(states).toEqual([
            { state: 'handled', n: 1 },
            { state: 'pending', n: 2 },
        ]);
        await Promise.race([run.catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    }, 20_000);

    it('records a crawl whose run() fails as stopped (resumable), not finished', async () => {
        site = await startFixtureSite(linkedSite(2));
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const { cb, errors, completed } = callbacks();
        const logs: string[] = [];
        cb.onLogMessage = (level, message) => logs.push(`${level} ${message}`);
        const run = vi.spyOn(CheerioCrawler.prototype, 'run').mockRejectedValueOnce(new Error('disk I/O error'));
        try {
            await new CrawlEngine(store, sid, cb).start('new');
        } finally {
            run.mockRestore();
        }

        const session = store.sessions.get(sid)!;
        expect(session.status).toBe('stopped');
        expect(session.endedAt).toBeNull();
        expect(session.ownerPid).toBeNull();
        expect(session.heartbeatAt).toBeNull();
        const states = store.db
            .prepare('SELECT state, COUNT(*) AS n FROM queue WHERE session_id = ? GROUP BY state')
            .all(sid) as { state: string; n: number }[];
        expect(states).toEqual([{ state: 'pending', n: 1 }]);
        expect(errors.some((e) => e.includes('disk I/O error'))).toBe(true);
        expect(logs.some((l) => l.startsWith('ERROR') && l.includes('disk I/O error'))).toBe(true);
        // The UI still leaves the crawling state.
        expect(completed).toHaveLength(1);
    }, 20_000);

    it('stops writing when another process takes the session lock over', async () => {
        // The slow pages answer once the engine has noticed, however slow the machine is.
        let answer = () => {};
        const after = new Promise<void>((resolve) => (answer = resolve));
        const routes: Record<string, FixtureRoute> = {
            '/': { body: '<a href="/slow1">1</a><a href="/slow2">2</a><a href="/later">3</a>' },
            '/slow1': { body: '<a href="/x1">x</a>', after },
            '/slow2': { body: '<a href="/x2">x</a>', after },
            '/later': { body: 'later' },
        };
        site = await startFixtureSite(routes);
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, { ...FAST, maxConcurrency: 2 });
        const { cb, errors, completed } = callbacks();
        const engine = new CrawlEngine(store, sid, cb, { heartbeatIntervalMs: 50 });
        const run = engine.start('new');

        const deadline = Date.now() + 10_000;
        // Wait for both slow fetches to be in flight and for the start page's row to be flushed: a write
        // still buffered at takeover time may land before the next heartbeat notices (accepted window).
        const flushed = () => store!.db.prepare('SELECT COUNT(*) AS n FROM pages WHERE session_id = ?').get(sid)!['n'] === 1;
        while ((site.requests.filter((r) => r.path.startsWith('/slow')).length < 2 || !flushed()) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        // Another process found our heartbeat stale and took the session over.
        const takenAt = Date.now();
        store.db
            .prepare("UPDATE sessions SET owner_pid = 999999, heartbeat_at = ?, status = 'running' WHERE id = ?")
            .run(takenAt, sid);
        const snapshot = () => ({
            session: store!.db.prepare('SELECT status, owner_pid, heartbeat_at, stats_json FROM sessions WHERE id = ?').get(sid),
            queue: store!.db.prepare('SELECT id, state, locked_until FROM queue WHERE session_id = ? ORDER BY id').all(sid),
            pages: store!.db.prepare('SELECT url_id, seq FROM pages WHERE session_id = ? ORDER BY seq').all(sid),
        });
        const before = snapshot();

        while (!errors.some((e) => e.includes('lost session lock')) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(errors.some((e) => e.includes('lost session lock'))).toBe(true);
        // Let the slow requests finish: their results must not be written.
        answer();
        await new Promise((r) => setTimeout(r, 1500));
        await Promise.race([run.catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);

        expect(snapshot()).toEqual(before);
        expect(store.buffer.pending).toBe(0);
        expect(site.requests.some((r) => r.path === '/later')).toBe(false);
        expect(completed).toHaveLength(1);
        engine.abort(); // A later user quit must not write either.
        expect(snapshot()).toEqual(before);
    }, 20_000);
});
