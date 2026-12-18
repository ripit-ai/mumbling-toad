import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RedirectType } from '../crawler/types.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import type { AnalysisContext } from './index.js';
import { getChainFor, iterateChains, MAX_CHAIN_HOPS, redirectChains } from './redirect-chains.js';

const E = 'https://e.com';
const u = (p: string) => `${E}/${p}`;

describe('redirect chains analysis', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    /** A redirect row `from` → `to` (rows are given seqs in call order). */
    const hop = (from: string, to: string, type: RedirectType = '301') => {
        const clientSide = type === 'meta-refresh' || type === 'javascript';
        const status = clientSide ? 200 : Number(type);
        store.pages.upsert(sid, makeNewPage(u(from), {
            statusCode: status, fetchStatus: clientSide ? 'ok' : 'redirect',
            redirectUrl: u(to), redirectType: type,
        }));
    };
    const final = (path: string, statusCode = 200) => {
        store.pages.upsert(sid, makeNewPage(u(path), { statusCode, fetchStatus: statusCode >= 400 ? 'http-error' : 'ok' }));
    };

    const run = async () => {
        const pct: number[] = [];
        const ctx: AnalysisContext = { store, sessionId: sid, progress: (p) => pct.push(p) };
        await redirectChains.run(ctx);
        return pct;
    };
    const rowCount = () =>
        (store.db.prepare('SELECT COUNT(*) AS n FROM redirect_chains WHERE session_id = ?').get(sid) as { n: number }).n;

    it('A→B→C(200) gives one chain with 2 hops, final C, status 200, not a loop', async () => {
        hop('a', 'b');
        hop('b', 'c');
        final('c');
        await run();
        expect(rowCount()).toBe(1);
        expect(getChainFor(store, sid, u('a'))).toEqual({
            startUrl: u('a'), finalUrl: u('c'), hops: 2, hopUrls: [u('a'), u('b'), u('c')],
            finalStatusCode: 200, isLoop: false, hasTemporary: false,
        });
    });

    it('A→B(302)→C has a temporary hop', async () => {
        hop('a', 'b');
        hop('b', 'c', '302');
        final('c');
        await run();
        expect(getChainFor(store, sid, u('a'))?.hasTemporary).toBe(true);
    });

    it('a meta refresh hop counts as temporary', async () => {
        hop('a', 'b', 'meta-refresh');
        final('b');
        await run();
        expect(getChainFor(store, sid, u('a'))).toMatchObject({ hops: 1, hasTemporary: true, finalUrl: u('b') });
    });

    it('a JavaScript redirect hop counts as temporary', async () => {
        hop('a', 'b', 'javascript');
        final('b');
        await run();
        expect(getChainFor(store, sid, u('a'))).toMatchObject({ hops: 1, hasTemporary: true, finalUrl: u('b') });
    });

    it('D→E(404) gives final status 404', async () => {
        hop('d', 'e');
        final('e', 404);
        await run();
        expect(getChainFor(store, sid, u('d'))).toMatchObject({ finalUrl: u('e'), finalStatusCode: 404, hops: 1 });
    });

    it('F→(uncrawled G) gives final G with a null status', async () => {
        hop('f', 'g');
        await run();
        expect(getChainFor(store, sid, u('f'))).toMatchObject({
            finalUrl: u('g'), finalStatusCode: null, hops: 1, hopUrls: [u('f'), u('g')], isLoop: false,
        });
    });

    it('a pure cycle X→Y→X gives one loop chain starting at the lower seq (Review Focus 1)', async () => {
        final('home');
        hop('y', 'x');
        hop('x', 'y');
        await run();
        expect(rowCount()).toBe(1);
        expect(getChainFor(store, sid, u('x'))).toEqual({
            startUrl: u('y'), finalUrl: null, hops: 2, hopUrls: [u('y'), u('x'), u('y')],
            finalStatusCode: null, isLoop: true, hasTemporary: false,
        });
    });

    it('S→X entering a cycle gives one start chain that loops and no extra pure-cycle chain', async () => {
        hop('x', 'y');
        hop('y', 'x', '307');
        hop('s', 'x');
        await run();
        expect(rowCount()).toBe(1);
        expect(getChainFor(store, sid, u('s'))).toEqual({
            startUrl: u('s'), finalUrl: null, hops: 3, hopUrls: [u('s'), u('x'), u('y'), u('x')],
            finalStatusCode: null, isLoop: true, hasTemporary: true,
        });
    });

    it('running twice leaves the same row count', async () => {
        hop('a', 'b');
        hop('b', 'c');
        final('c');
        hop('d', 'e');
        hop('p', 'q');
        hop('q', 'p');
        await run();
        expect(rowCount()).toBe(3);
        await run();
        expect(rowCount()).toBe(3);
    });

    it('getChainFor(B) returns the A→B→C chain; unknown and non-chain URLs give undefined', async () => {
        hop('a', 'b');
        hop('b', 'c');
        final('c');
        final('lonely');
        await run();
        expect(getChainFor(store, sid, u('b'))?.startUrl).toBe(u('a'));
        expect(getChainFor(store, sid, u('c'))?.startUrl).toBe(u('a'));
        expect(getChainFor(store, sid, u('lonely'))).toBeUndefined();
        expect(getChainFor(store, sid, u('nope'))).toBeUndefined();
    });

    it('caps chains at MAX_CHAIN_HOPS: 200 starts into one 500-hop chain stay small and fast (S5)', async () => {
        store.db.exec('BEGIN');
        for (let i = 0; i < 500; i++) hop(`c${i}`, `c${i + 1}`);
        final('c500');
        for (let i = 0; i < 200; i++) hop(`s${i}`, 'c0');
        store.db.exec('COMMIT');
        const started = performance.now();
        await run();
        const elapsed = performance.now() - started;
        const rows = store.db
            .prepare('SELECT start_url_id, hops, is_loop, final_status_code FROM redirect_chains WHERE session_id = ?')
            .all(sid) as { hops: number; is_loop: number; final_status_code: number | null }[];
        // One chain per start, and the tail beyond the caps is not mistaken for pure cycles.
        expect(rows).toHaveLength(200);
        expect(rows.every((r) => r.hops <= MAX_CHAIN_HOPS)).toBe(true);
        expect(getChainFor(store, sid, u('s7'))).toMatchObject({
            hops: MAX_CHAIN_HOPS, isLoop: false, finalStatusCode: null, finalUrl: u(`c${MAX_CHAIN_HOPS - 1}`),
        });
        expect(elapsed).toBeLessThan(2000);
    });

    it('a pure cycle longer than the cap is still one loop chain', async () => {
        store.db.exec('BEGIN');
        for (let i = 0; i < 250; i++) hop(`k${i}`, `k${(i + 1) % 250}`);
        store.db.exec('COMMIT');
        await run();
        expect(rowCount()).toBe(1);
        expect(getChainFor(store, sid, u('k0'))).toMatchObject({ startUrl: u('k0'), hops: MAX_CHAIN_HOPS, isLoop: true, finalUrl: null });
    });

    it('reads redirect rows in batches across a large session and reports progress up to 100', async () => {
        store.db.exec('BEGIN');
        for (let i = 0; i < 6000; i++) {
            store.pages.upsert(sid, makeNewPage(u(`r${i}`), {
                statusCode: 301, fetchStatus: 'redirect', redirectUrl: u(`t${i}`), redirectType: '301',
            }));
        }
        store.db.exec('COMMIT');
        const pct = await run();
        expect(rowCount()).toBe(6000);
        expect(pct.at(-1)).toBe(100);
        expect(pct.length).toBeGreaterThan(1);
    });

    it('iterateChains yields every chain by start id, as getChainFor reads it, across batches', async () => {
        hop('a', 'b');
        hop('b', 'c');
        final('c');
        hop('p', 'q');
        hop('q', 'p');
        await run();
        const chains = [...iterateChains(store, sid, 1)];
        expect(chains).toEqual([getChainFor(store, sid, u('a')), getChainFor(store, sid, u('p'))]);
        expect([...iterateChains(store, sid)]).toEqual(chains);
    });
});
