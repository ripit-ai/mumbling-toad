import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import type { CrawlOptions } from './types.js';

/** What the stubbed runAnalyses does: set per test. */
type RunArgs = [store: unknown, sid: number, onProgress: unknown, analyses: unknown, signal?: AbortSignal];
const stub = vi.hoisted(() => ({ run: (async () => {}) as (...args: RunArgs) => Promise<void> }));
vi.mock('../analysis/index.js', () => ({
    runAnalyses: (...args: RunArgs) => stub.run(...args),
}));

const { CrawlEngine } = await import('./engine.js');

const FAST: Partial<CrawlOptions> = { requestDelayMs: 0, maxConcurrency: 1, respectRobotsTxt: false, readSitemaps: false };

describe('CrawlEngine analysis phase and the session lock (m1)', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
        site = undefined;
    });

    async function setUp() {
        site = await startFixtureSite({ '/': { body: '<html><head><title>home</title></head><body></body></html>' } });
        store = Store.open(tmpFile());
        const sid = makeSession(store, `${site.url}/`, FAST);
        const cb = { onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn() };
        return { s: store, sid, engine: new CrawlEngine(store, sid, cb, { heartbeatIntervalMs: 20 }) };
    }

    it('keeps the heartbeat advancing during a slow analysis', async () => {
        const { s, sid, engine } = await setUp();
        const beats: number[] = [];
        stub.run = async () => {
            for (let i = 0; i < 6; i++) {
                await new Promise((r) => setTimeout(r, 40));
                beats.push(s.sessions.get(sid)!.heartbeatAt ?? 0);
            }
        };
        await engine.start('new');
        expect(new Set(beats).size).toBeGreaterThan(2);
        expect(beats.at(-1)!).toBeGreaterThan(beats[0]!);
        expect(s.sessions.get(sid)).toMatchObject({ status: 'finished', ownerPid: null });
    }, 20_000);

    it('aborts the analysis when the heartbeat finds the session taken over', async () => {
        const { s, sid, engine } = await setUp();
        let aborted = false;
        stub.run = async (_st, _id, _p, _a, signal) => {
            s.db.prepare('UPDATE sessions SET owner_pid = ?, heartbeat_at = ? WHERE id = ?').run(process.ppid, Date.now(), sid);
            for (let i = 0; i < 50 && !signal?.aborted; i++) await new Promise((r) => setTimeout(r, 10));
            aborted = signal?.aborted ?? false;
        };
        await engine.start('new');
        expect(aborted).toBe(true);
        // The other process keeps its lock: our releaseLock is owner-guarded.
        expect(s.sessions.get(sid)!.ownerPid).toBe(process.ppid);
    }, 20_000);
});
