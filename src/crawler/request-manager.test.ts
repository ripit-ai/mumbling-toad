import { CheerioCrawler, Configuration, Request, log } from 'crawlee';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { canonicalizeUrl } from '../utils.js';
import { SqliteRequestManager } from './request-manager.js';
import { NO_AUDIT_FIELDS, type NewPage } from './types.js';

const BASE = 'https://e.com';

function newSession(store: Store): number {
    return store.sessions.create({
        startUrl: BASE,
        options: DEFAULT_CRAWL_OPTIONS,
        appVersion: 'test',
        crawleeVersion: '4.0.0',
    }).id;
}

function page(url: string): NewPage {
    return {
        url,
        finalUrl: url,
        statusCode: 200,
        fetchStatus: 'ok',
        errorMessage: null,
        contentType: 'text/html',
        responseTimeMs: 1,
        ttfbMs: null,
        htmlBytes: null,
        crawlDepth: 0,
        title: '',
        metaDescription: '',
        h1: '',
        wordCount: 0,
        canonical: '',
        metaRobots: '',
        xRobotsTag: '',
        isIndexable: true,
        indexabilityReasons: [],
        redirectUrl: null,
        redirectType: null,
        outlinksCount: 0,
        crawledAt: Date.now(),
        screenshotPath: null,
        custom: null,
        ...NO_AUDIT_FIELDS,
    };
}

describe('SqliteRequestManager', () => {
    let store: Store;
    let sid: number;
    let rm: SqliteRequestManager;

    function setup(opts?: { lockSecs?: number; maxFetches?: number }) {
        store = Store.open(':memory:');
        sid = newSession(store);
        rm = new SqliteRequestManager(store, sid, opts);
    }

    afterEach(() => store?.close());

    it('fetches in FIFO order', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        await rm.addRequest({ url: `${BASE}/2` });
        await rm.addRequest({ url: `${BASE}/3` });
        expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/1`);
        expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/2`);
        expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/3`);
        expect(await rm.fetchNextRequest()).toBeNull();
    });

    it('reports duplicates as already present', async () => {
        setup();
        const first = await rm.addRequest({ url: `${BASE}/a` });
        const second = await rm.addRequest({ url: `${BASE}/a#frag` });
        expect(first.wasAlreadyPresent).toBe(false);
        expect(second.wasAlreadyPresent).toBe(true);
        expect(second.requestId).toBe(first.requestId);
        expect(second.uniqueKey).toBe(canonicalizeUrl(`${BASE}/a`));
        expect(await rm.getTotalCount()).toBe(1);
    });

    it('treats /a and /a/ as distinct (canonicalizeUrl keys, also for Request instances)', async () => {
        setup();
        await rm.addRequest(new Request({ url: `${BASE}/a` }));
        const res = await rm.addRequestsBatched([new Request({ url: `${BASE}/a/` }), `${BASE}/a`]);
        expect(res.addedRequests.map((r) => r.wasAlreadyPresent)).toEqual([false, true]);
        expect(await rm.getTotalCount()).toBe(2);
    });

    it('keeps an explicit uniqueKey', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/x`, uniqueKey: 'custom' });
        const r = await rm.fetchNextRequest();
        expect(r?.uniqueKey).toBe('custom');
    });

    it('serves forefront requests first', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        await rm.addRequest({ url: `${BASE}/2` }, { forefront: true });
        await rm.addRequest({ url: `${BASE}/3` }, { forefront: true });
        const urls = [];
        for await (const r of rm) urls.push(r.url);
        expect(urls).toEqual([`${BASE}/3`, `${BASE}/2`, `${BASE}/1`]);
    });

    it('re-serves a fetched but unhandled request once its lock expires', async () => {
        setup({ lockSecs: 0 });
        await rm.addRequest({ url: `${BASE}/1` });
        const a = await rm.fetchNextRequest();
        await new Promise((r) => setTimeout(r, 5));
        const b = await rm.fetchNextRequest();
        expect(b?.url).toBe(a?.url);
        expect(b?.id).toBe(a?.id);
    });

    it('does not re-serve a request whose handled mark is still buffered', async () => {
        setup({ lockSecs: 0 });
        await rm.addRequest({ url: `${BASE}/1` });
        const a = (await rm.fetchNextRequest())!;
        await rm.markRequestAsHandled(a);
        expect(store.buffer.pending).toBe(1);
        await new Promise((r) => setTimeout(r, 5));
        expect(await rm.fetchNextRequest()).toBeNull();
    });

    it('re-serves a request whose handled mark was in a rolled-back batch', async () => {
        setup({ lockSecs: 0 });
        await rm.addRequest({ url: `${BASE}/1` });
        const a = (await rm.fetchNextRequest())!;
        store.buffer.enqueue(() => {
            throw new Error('boom');
        });
        await rm.markRequestAsHandled(a);
        expect(() => store.buffer.flush()).toThrow('boom');
        expect(await rm.getHandledCount()).toBe(0);
        await new Promise((r) => setTimeout(r, 5));
        expect((await rm.fetchNextRequest())?.id).toBe(a.id);
        expect(await rm.getHandledCount()).toBe(0);
    });

    it('re-serves a request whose handled mark was rolled back by a maxOps auto-flush', async () => {
        setup({ lockSecs: 0 });
        // Fill the buffer to one below its default maxOps (500), starting with a throwing op.
        await rm.addRequest({ url: `${BASE}/1` });
        const a = (await rm.fetchNextRequest())!;
        store.buffer.enqueue(() => {
            throw new Error('boom');
        });
        for (let i = 0; i < 498; i++) store.buffer.enqueue(() => {});
        await expect(rm.markRequestAsHandled(a)).rejects.toThrow('boom'); // 500th op triggers flush
        expect(store.buffer.pending).toBe(0);
        expect(await rm.getHandledCount()).toBe(0);
        await new Promise((r) => setTimeout(r, 5));
        expect((await rm.fetchNextRequest())?.id).toBe(a.id);
    });

    it('fetch queries use the state index without a temp b-tree', () => {
        setup();
        const plans = rm.explainFetchQueries();
        expect(plans.length).toBeGreaterThanOrEqual(2);
        for (const plan of plans) {
            expect(plan).toMatch(/USING (COVERING )?INDEX queue_session_state_order/);
            expect(plan).not.toMatch(/TEMP B-TREE/);
        }
    });

    it('does not re-serve a locked request', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        await rm.fetchNextRequest();
        expect(await rm.fetchNextRequest()).toBeNull();
    });

    it('reclaimRequest preserves retryCount and other state', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1`, userData: { k: 1 } });
        const r = (await rm.fetchNextRequest())!;
        r.retryCount = 2;
        r.errorMessages.push('nope');
        const info = await rm.reclaimRequest(r);
        expect(info?.requestId).toBe(r.id);
        const again = (await rm.fetchNextRequest())!;
        expect(again.retryCount).toBe(2);
        expect(again.errorMessages).toEqual(['nope']);
        expect(again.userData).toMatchObject({ k: 1 });
    });

    it('reclaimRequest with forefront puts it ahead of older requests', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        await rm.addRequest({ url: `${BASE}/2` });
        const r1 = (await rm.fetchNextRequest())!;
        await rm.reclaimRequest(r1); // back of its original slot: still first
        const again = (await rm.fetchNextRequest())!;
        expect(again.url).toBe(`${BASE}/1`);
        const r2 = (await rm.fetchNextRequest())!;
        expect(r2.url).toBe(`${BASE}/2`);
        await rm.reclaimRequest(r2, { forefront: true });
        await rm.reclaimRequest(again);
        expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/2`);
    });

    it('resetInProgress returns the number of in-progress rows reset', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        await rm.addRequest({ url: `${BASE}/2` });
        await rm.fetchNextRequest();
        expect(rm.resetInProgress()).toBe(1);
        expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/1`);
    });

    it('reports counts after mixed operations', async () => {
        setup();
        await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`, `${BASE}/3`, `${BASE}/4`, `${BASE}/1`]);
        const a = (await rm.fetchNextRequest())!;
        const b = (await rm.fetchNextRequest())!;
        await rm.markRequestAsHandled(a); // buffered
        await rm.reclaimRequest(b);
        expect(await rm.getTotalCount()).toBe(4);
        expect(await rm.getHandledCount()).toBe(1);
        expect(await rm.getPendingCount()).toBe(3);
        store.buffer.flush();
        expect(await rm.getHandledCount()).toBe(1);
        expect(await rm.getPendingCount()).toBe(3);
    });

    it('markRequestAsHandled goes through the write buffer', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        const r = (await rm.fetchNextRequest())!;
        await rm.markRequestAsHandled(r);
        const state = () =>
            (store.db.prepare('SELECT state FROM queue WHERE session_id = ?').get(sid) as { state: string }).state;
        expect(state()).toBe('in-progress');
        store.buffer.flush();
        expect(state()).toBe('handled');
    });

    it('checkReadiness: ready, then waiting while in progress, then finished after handled marks', async () => {
        setup();
        expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        await rm.addRequest({ url: `${BASE}/1` });
        expect(await rm.checkReadiness()).toEqual({ status: 'ready' });
        const r = (await rm.fetchNextRequest())!;
        expect((await rm.checkReadiness()).status).toBe('waiting');
        await rm.markRequestAsHandled(r);
        expect(store.buffer.pending).toBe(1);
        expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        expect(store.buffer.pending).toBe(0); // flushed first
    });

    it('addRequestsBatched honours maxNewRequests and reports the rest as over limit', async () => {
        setup();
        await rm.addRequest({ url: `${BASE}/1` });
        const res = await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`, `${BASE}/3`, `${BASE}/4`], {
            maxNewRequests: 2,
            waitForAllRequestsToBeAdded: true,
        });
        expect(res.addedRequests.filter((r) => !r.wasAlreadyPresent)).toHaveLength(2);
        expect(res.requestsOverLimit).toEqual([{ url: `${BASE}/4` }]);
        expect(await rm.getTotalCount()).toBe(3);
        expect(await res.waitForAllRequestsToBeAdded).toEqual([]);
    });

    it('purge removes every queue row of the session', async () => {
        setup();
        await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`]);
        await rm.purge();
        expect(await rm.getTotalCount()).toBe(0);
    });

    describe('fetch budget (maxFetches)', () => {
        it('stops serving once the budget is used, but still accepts new requests', async () => {
            setup({ maxFetches: 2 });
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`, `${BASE}/3`]);
            const a = (await rm.fetchNextRequest())!;
            const b = (await rm.fetchNextRequest())!;
            expect(await rm.fetchNextRequest()).toBeNull();
            await rm.markRequestAsHandled(a);
            await rm.markRequestAsHandled(b);
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
            const added = await rm.addRequest({ url: `${BASE}/4` });
            expect(added.wasAlreadyPresent).toBe(false);
            expect(await rm.getTotalCount()).toBe(4);
            expect(await rm.fetchNextRequest()).toBeNull();
            const pending = store.db
                .prepare("SELECT COUNT(*) AS n FROM queue WHERE session_id = ? AND state = 'pending'")
                .get(sid) as { n: number };
            expect(pending.n).toBe(2);
        });

        it('waits for in-progress requests of this run before reporting finished', async () => {
            setup({ maxFetches: 1 });
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`]);
            const a = (await rm.fetchNextRequest())!;
            expect((await rm.checkReadiness()).status).toBe('waiting');
            await rm.markRequestAsHandled(a);
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        });

        it('still serves retries of requests already fetched in this run', async () => {
            setup({ maxFetches: 1 });
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`]);
            const a = (await rm.fetchNextRequest())!;
            a.retryCount = 1;
            await rm.reclaimRequest(a);
            expect((await rm.checkReadiness()).status).toBe('ready');
            const again = (await rm.fetchNextRequest())!;
            expect(again.id).toBe(a.id);
            expect(again.retryCount).toBe(1);
            expect(await rm.fetchNextRequest()).toBeNull();
        });

        it('releaseFetch gives back the slot of a request skipped before its fetch', async () => {
            setup({ maxFetches: 1 });
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`]);
            const a = (await rm.fetchNextRequest())!;
            rm.releaseFetch(a.id!);
            await rm.markRequestAsHandled(a);
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/2`);
            expect(await rm.fetchNextRequest()).toBeNull();
        });

        it('serves image requests (resources) without counting them, before and after the budget is spent', async () => {
            setup({ maxFetches: 1 });
            await rm.addRequestsBatched([
                `${BASE}/1`,
                { url: `${BASE}/a.png`, userData: { image: true } },
                `${BASE}/2`,
                { url: `${BASE}/b.png`, userData: { image: true } },
            ]);
            const served: string[] = [];
            for (let r = await rm.fetchNextRequest(); r; r = await rm.fetchNextRequest()) {
                served.push(r.url);
                await rm.markRequestAsHandled(r);
            }
            // /2 is over the page budget; both images are served all the same.
            expect(served).toEqual([`${BASE}/1`, `${BASE}/a.png`, `${BASE}/b.png`]);
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        });

        it('reports ready while only resources remain past the budget, and re-serves an expired resource', async () => {
            setup({ maxFetches: 1, lockSecs: 0 });
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`]);
            await rm.markRequestAsHandled((await rm.fetchNextRequest())!);
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
            await rm.addRequest({ url: `${BASE}/a.png`, userData: { image: true } });
            expect((await rm.checkReadiness()).status).toBe('ready');
            const first = (await rm.fetchNextRequest())!;
            expect(first.url).toBe(`${BASE}/a.png`);
            // Its lock (0 s) has expired without a handled mark: served again, as any request would be.
            await new Promise((r) => setTimeout(r, 5));
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/a.png`);
        });

        it('marks only requests with userData.image as resources in the queue', async () => {
            setup();
            await rm.addRequestsBatched([`${BASE}/1`, { url: `${BASE}/a.png`, userData: { image: true } }]);
            const rows = store.db.prepare('SELECT url, is_resource FROM queue WHERE session_id = ? ORDER BY id').all(sid);
            expect(rows).toEqual([
                { url: `${BASE}/1`, is_resource: 0 },
                { url: `${BASE}/a.png`, is_resource: 1 },
            ]);
        });

        it('a budget of 0 serves nothing', async () => {
            setup({ maxFetches: 0 });
            await rm.addRequest({ url: `${BASE}/1` });
            expect(await rm.fetchNextRequest()).toBeNull();
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        });

        it('limits a real crawl to the budget while persisting the discovered frontier', async () => {
            log.setLevel(log.LEVELS.OFF);
            const site = await startFixtureSite({
                '/': { body: '<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a><a href="/d">d</a>' },
                '/a': { body: 'a' },
                '/b': { body: 'b' },
                '/c': { body: 'c' },
                '/d': { body: 'd' },
            });
            try {
                setup({ maxFetches: 2 });
                await rm.addRequest({ url: `${site.url}/` });
                await new CheerioCrawler({
                    requestManager: rm,
                    maxConcurrency: 1,
                    configuration: new Configuration({ persistStorage: false }),
                    requestHandler: async ({ enqueueLinks }) => {
                        await enqueueLinks();
                    },
                }).run();
                store.buffer.flush();
                expect(site.requests).toHaveLength(2);
                expect(await rm.getTotalCount()).toBe(5);
                expect(await rm.getHandledCount()).toBe(2);
            } finally {
                await site.close();
            }
        }, 20_000);
    });

    describe('deferred requests (sitemap URLs)', () => {
        it('serves deferred requests after normal ones added later', async () => {
            setup();
            await rm.addRequestsBatched([{ url: `${BASE}/a`, userData: { sitemap: true } }, `${BASE}/b`]);
            const b = (await rm.fetchNextRequest())!;
            expect(b.url).toBe(`${BASE}/b`);
            await rm.markRequestAsHandled(b);
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/a`);
        });

        it('promotes a pending deferred request when a link adds it, with the link’s depth', async () => {
            setup();
            await rm.addRequestsBatched([{ url: `${BASE}/x`, crawlDepth: 1, userData: { sitemap: true } }]);
            const added = await rm.addRequest({ url: `${BASE}/x`, crawlDepth: 3 });
            expect(added.wasAlreadyPresent).toBe(true);
            await rm.addRequest({ url: `${BASE}/y` });
            const first = (await rm.fetchNextRequest())!;
            expect(first.url).toBe(`${BASE}/x`);
            // crawlee 4 keeps the depth in userData.__crawlee (the crawlDepth getter needs a crawl context).
            expect((first.userData['__crawlee'] as { crawlDepth?: number }).crawlDepth).toBe(3);
            expect(first.userData['sitemap']).toBeUndefined();
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/y`);
            expect(await rm.getTotalCount()).toBe(2);
        });

        it('puts a promoted request behind the normal requests already queued', async () => {
            setup();
            await rm.addRequestsBatched([
                { url: `${BASE}/x`, userData: { sitemap: true } },
                { url: `${BASE}/z`, userData: { sitemap: true } },
            ]);
            await rm.addRequest({ url: `${BASE}/y` });
            await rm.addRequest({ url: `${BASE}/z`, crawlDepth: 2 });
            await rm.addRequest({ url: `${BASE}/w` });
            const order: string[] = [];
            for (let r = await rm.fetchNextRequest(); r; r = await rm.fetchNextRequest()) {
                order.push(new URL(r.url).pathname);
                await rm.markRequestAsHandled(r);
            }
            expect(order).toEqual(['/y', '/z', '/w', '/x']);
        });

        it('holds sitemap-only requests back while a page is in flight, but not while only an image is', async () => {
            setup();
            await rm.addRequestsBatched([`${BASE}/a`, { url: `${BASE}/s`, userData: { sitemap: true } }]);
            const a = (await rm.fetchNextRequest())!;
            expect(a.url).toBe(`${BASE}/a`);
            expect(await rm.fetchNextRequest()).toBeNull();
            const waiting = await rm.checkReadiness();
            expect(waiting.status).toBe('waiting');
            expect(waiting).toHaveProperty('readyAt');
            await rm.addRequest({ url: `${BASE}/i.png`, userData: { image: true } });
            const image = (await rm.fetchNextRequest())!;
            expect(image.url).toBe(`${BASE}/i.png`);
            await rm.markRequestAsHandled(a);
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/s`);
        });

        it('does not demote a normal request that a sitemap lists later', async () => {
            setup();
            await rm.addRequestsBatched([`${BASE}/x`, `${BASE}/y`]);
            await rm.addRequestsBatched([{ url: `${BASE}/x`, crawlDepth: 1, userData: { sitemap: true } }]);
            expect((await rm.fetchNextRequest())?.url).toBe(`${BASE}/x`);
        });

        it('holdOpen keeps an empty queue waiting until every hold is released', async () => {
            setup();
            const release = rm.holdOpen();
            const release2 = rm.holdOpen();
            expect((await rm.checkReadiness()).status).toBe('waiting');
            release();
            release(); // a second call is harmless
            expect((await rm.checkReadiness()).status).toBe('waiting');
            await rm.addRequest({ url: `${BASE}/a` });
            expect((await rm.checkReadiness()).status).toBe('ready');
            await rm.markRequestAsHandled((await rm.fetchNextRequest())!);
            release2();
            expect(await rm.checkReadiness()).toEqual({ status: 'finished' });
        });
    });

    it('recordPacingSignal is unsupported', () => {
        setup();
        expect(rm.recordPacingSignal({ reason: 'rateLimited', url: BASE })).toBe(false);
    });

    describe('in-memory counts', () => {
        function dbCounts() {
            return store.db
                .prepare(
                    `SELECT COUNT(*) AS total, COALESCE(SUM(state = 'handled'), 0) AS handled
                     FROM queue WHERE session_id = ?`,
                )
                .get(sid) as { total: number; handled: number };
        }

        async function expectCountsMatchDb() {
            store.buffer.flush();
            const { total, handled } = dbCounts();
            expect(await rm.getTotalCount()).toBe(total);
            expect(await rm.getHandledCount()).toBe(handled);
            expect(await rm.getPendingCount()).toBe(total - handled);
        }

        it('does not re-count the queue table once loaded', async () => {
            setup();
            await rm.addRequest({ url: `${BASE}/1` });
            expect(await rm.getTotalCount()).toBe(1);
            // A row written behind the manager's back (never happens while it owns the session):
            // the cached count proves getTotalCount/getPendingCount no longer run COUNT(*) per call.
            store.db
                .prepare(
                    `INSERT INTO queue (session_id, id, unique_key, url, request_json, state, order_key)
                     VALUES (?, 99, 'x', 'x', '{}', 'pending', 99)`,
                )
                .run(sid);
            expect(await rm.getTotalCount()).toBe(1);
            expect(await rm.getPendingCount()).toBe(1);
        });

        it('match the database after adds, duplicates, handled marks, rollbacks, reclaims and purge', async () => {
            setup();
            await rm.addRequest({ url: `${BASE}/a` });
            await rm.addRequestsBatched([`${BASE}/b`, `${BASE}/c`, `${BASE}/a`, `${BASE}/d`]);
            await expectCountsMatchDb();

            const a = (await rm.fetchNextRequest())!;
            const b = (await rm.fetchNextRequest())!;
            const c = (await rm.fetchNextRequest())!;
            await rm.markRequestAsHandled(a);
            expect(await rm.getHandledCount()).toBe(1); // buffered marks count
            await expectCountsMatchDb();

            // A rolled-back batch takes its handled mark with it.
            await rm.markRequestAsHandled(b);
            store.buffer.enqueue(() => {
                throw new Error('boom');
            });
            expect(() => store.buffer.flush()).toThrow('boom');
            await expectCountsMatchDb();
            expect(await rm.getHandledCount()).toBe(1);

            // Adds after a rollback, a reclaim, and a mark of an already-handled request.
            await rm.addRequest({ url: `${BASE}/e` }, { forefront: true });
            await rm.reclaimRequest(c);
            await rm.markRequestAsHandled(a);
            await expectCountsMatchDb();

            await rm.addRequestsBatched([`${BASE}/f`]);
            await expectCountsMatchDb();

            rm.resetInProgress();
            await expectCountsMatchDb();

            await rm.purge();
            await expectCountsMatchDb();
            await rm.addRequest({ url: `${BASE}/g` });
            await expectCountsMatchDb();
            expect(await rm.getTotalCount()).toBe(1);
        });

        it('load the existing counts of a resumed session', async () => {
            setup();
            await rm.addRequestsBatched([`${BASE}/1`, `${BASE}/2`, `${BASE}/3`]);
            await rm.markRequestAsHandled((await rm.fetchNextRequest())!);
            store.buffer.flush();
            rm.dispose();
            rm = new SqliteRequestManager(store, sid);
            await expectCountsMatchDb();
            expect(await rm.getPendingCount()).toBe(2);
        });
    });
});

describe('SqliteRequestManager crawl resume (integration)', () => {
    const PAGES = 30;
    let site: FixtureSite;

    beforeAll(() => {
        log.setLevel(log.LEVELS.OFF);
    });

    afterEach(async () => {
        await site?.close();
    });

    /** Proxy recording every member crawlee touches on the manager. */
    function spy(target: SqliteRequestManager, seen: Set<string>): SqliteRequestManager {
        return new Proxy(target, {
            get(t, prop) {
                seen.add(String(prop));
                const v = Reflect.get(t, prop, t) as unknown;
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
            },
            has(t, prop) {
                seen.add(`in:${String(prop)}`);
                return Reflect.has(t, prop);
            },
        });
    }

    function crawler(
        store: Store,
        sessionId: number,
        requestManager: SqliteRequestManager,
        opts: { maxRequestsPerCrawl?: number; maxConcurrency?: number; flushBeforePath?: string },
    ) {
        return new CheerioCrawler({
            requestManager,
            maxRequestsPerCrawl: opts.maxRequestsPerCrawl,
            maxConcurrency: opts.maxConcurrency,
            maxRequestRetries: 1,
            configuration: new Configuration({ persistStorage: false }),
            requestHandler: async ({ request, enqueueLinks }) => {
                const url = canonicalizeUrl(request.url);
                if (opts.flushBeforePath && new URL(url).pathname === opts.flushBeforePath) {
                    store.buffer.flush();
                }
                store.buffer.enqueue(() => store.pages.upsert(sessionId, page(url)));
                await enqueueLinks();
            },
        });
    }

    it('resumes after a simulated kill with unflushed handled marks', async () => {
        const routes: Record<string, { body: string }> = {};
        for (let i = 1; i <= PAGES; i++) {
            const links = [i + 1, i + 2, i + 3]
                .filter((n) => n <= PAGES)
                .map((n) => `<a href="/p${n}">p${n}</a>`)
                .join(' ');
            routes[`/p${i}`] = { body: `<html><head><title>p${i}</title></head><body>${links}</body></html>` };
        }
        // /p20 fails once with a 500, so crawlee's retry path (reclaimRequest) runs in the resumed crawl.
        const p20 = routes['/p20']!;
        let p20Hits = 0;
        site = await startFixtureSite({
            ...routes,
            '/p20': () => (++p20Hits === 1 ? { status: 500, body: 'boom' } : p20),
        });
        const path = tmpFile();
        const seen = new Set<string>();

        // Run 1: limited, buffer timer never fires; one explicit flush commits p1..p4 (pages + handled marks).
        const store1 = Store.open(path);
        const sessionId = newSession(store1);
        const rm1 = new SqliteRequestManager(store1, sessionId);
        await rm1.addRequest({ url: `${site.url}/p1` });
        await crawler(store1, sessionId, spy(rm1, seen), {
            maxRequestsPerCrawl: 10,
            maxConcurrency: 1,
            flushBeforePath: '/p5',
        }).run();

        // Simulated kill: stop the timer, do NOT flush, abandon store1 (no close()).
        store1.buffer.stop();
        expect(store1.buffer.pending).toBeGreaterThan(0);

        // Run 2: fresh connection on the same file.
        const store2 = Store.open(path);
        try {
            const committedPages = store2.db
                .prepare('SELECT COUNT(*) AS n FROM pages WHERE session_id = ?')
                .get(sessionId) as { n: number };
            expect(committedPages.n).toBe(4);
            const rm2 = new SqliteRequestManager(store2, sessionId);
            expect(await rm2.getHandledCount()).toBe(4);
            expect(rm2.resetInProgress()).toBeGreaterThan(0); // in-flight / unflushed-handled URLs come back

            store2.buffer.start();
            await crawler(store2, sessionId, spy(rm2, seen), {}).run();
            store2.buffer.stop();
            store2.buffer.flush();

            const pages = store2.db
                .prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT url_id) AS d FROM pages WHERE session_id = ?')
                .get(sessionId) as { n: number; d: number };
            expect(pages.n).toBe(PAGES);
            expect(pages.d).toBe(PAGES);
            expect(await rm2.getHandledCount()).toBe(PAGES);
            expect(await rm2.checkReadiness()).toEqual({ status: 'finished' });

            expect(p20Hits).toBe(2);
            // p10 was handled in run 1 but its mark was never flushed, so it is crawled again.
            expect(site.requests.filter((r) => r.path === '/p10')).toHaveLength(2);
            expect(site.requests.filter((r) => r.path === '/p4')).toHaveLength(1);
            const requested = new Set(site.requests.map((r) => r.path));
            for (let i = 1; i <= PAGES; i++) expect(requested.has(`/p${i}`)).toBe(true);

            // 'then' is only a thenable probe from awaiting a value that may be the manager, not a member call.
            const members = [...seen].filter((m) => !m.startsWith('in:') && m !== 'then').sort();
            const interfaceMembers = new Set([
                'fetchNextRequest',
                'markRequestAsHandled',
                'reclaimRequest',
                'addRequest',
                'addRequestsBatched',
                'getTotalCount',
                'getPendingCount',
                'getHandledCount',
                'checkReadiness',
                'Symbol(Symbol.asyncIterator)',
                'recordPacingSignal',
                'purge',
                'setExpectedRequestProcessingTime',
                'extendRequestProcessingTime',
                'toTandem',
            ]);
            console.info(`[request-manager] crawlee touched: ${members.join(', ')}`);
            console.info(`[request-manager] crawlee probed (in): ${[...seen].filter((m) => m.startsWith('in:')).join(', ')}`);
            expect(members.filter((m) => !interfaceMembers.has(m))).toEqual([]);
        } finally {
            store2.close();
            store1.db.close(); // abandoned handle; its buffer was never flushed
        }
    }, 30_000);

});
