import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { screenshotFile, screenshotsRoot } from '../storage/paths.js';
import { SessionLockedError } from '../storage/sessions.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeSession, seedPages } from '../test-support/pages.js';
import { SqliteRequestManager } from '../crawler/request-manager.js';
import { CrawlEngine } from '../crawler/engine.js';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { startFixtureSite } from '../test-support/fixture-site.js';
import { HostMapClient } from '../test-support/host-map-client.js';
import {
    countPending,
    createSession,
    hasPendingWork,
    prepareRestart,
    recoverFailedStart,
    prepareResume,
    type RuntimeOverrides,
} from './lifecycle.js';

function queueStates(store: Store, sid: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of store.db
        .prepare('SELECT state, COUNT(*) AS n FROM queue WHERE session_id = ? GROUP BY state')
        .all(sid) as { state: string; n: number }[]) {
        out[r.state] = r.n;
    }
    return out;
}

async function seedQueue(store: Store, sid: number, urls: string[]): Promise<SqliteRequestManager> {
    const rm = new SqliteRequestManager(store, sid);
    for (const url of urls) await rm.addRequest({ url });
    return rm;
}

describe('session lifecycle', () => {
    let store: Store;

    beforeEach(() => {
        store = Store.open(tmpFile());
    });
    afterEach(() => {
        store.close();
    });

    it('records the version of crawlee that is installed', () => {
        const installed = JSON.parse(readFileSync(join(import.meta.dirname, '../../node_modules/crawlee/package.json'), 'utf8')) as { version: string };
        expect(createSession(store, 'https://e.com/', DEFAULT_CRAWL_OPTIONS).crawleeVersion).toBe(installed.version);
    });

    it('createSession stores the start URL and options as a running session', () => {
        const s = createSession(store, 'https://e.com/', { ...DEFAULT_CRAWL_OPTIONS, maxPages: 5 });
        expect(s.status).toBe('running');
        expect(s.startUrl).toBe('https://e.com/');
        expect(store.sessions.get(s.id)?.options.maxPages).toBe(5);
    });

    it('prepareResume marks a stopped session running, takes the lock and resets in-progress rows', async () => {
        const sid = makeSession(store);
        const rm = await seedQueue(store, sid, ['https://e.com/a', 'https://e.com/b']);
        await rm.fetchNextRequest(); // a -> in-progress
        rm.dispose();
        store.sessions.update(sid, { status: 'stopped' });
        expect(queueStates(store, sid)['in-progress']).toBe(1);

        const s = prepareResume(store, sid);
        expect(s.id).toBe(sid);
        expect(s.status).toBe('running');
        expect(s.ownerPid).toBe(process.pid);
        expect(queueStates(store, sid)).toEqual({ pending: 2 });
    });

    it('prepareResume refuses a session with a fresh lock held by another live process', () => {
        const sid = makeSession(store);
        store.sessions.update(sid, { status: 'stopped', ownerPid: process.ppid, heartbeatAt: Date.now() });
        expect(() => prepareResume(store, sid)).toThrow(SessionLockedError);
        try {
            prepareResume(store, sid);
        } catch (e) {
            expect((e as SessionLockedError).ownerPid).toBe(process.ppid);
            expect((e as Error).message).toBe(`Session ${sid} is being crawled by process ${process.ppid}`);
        }
        expect(store.sessions.get(sid)?.status).toBe('stopped');
    });

    it('prepareResume persists runtime overrides but never scope options', () => {
        const sid = makeSession(store, 'https://e.com/', { maxPages: 10, maxDepth: 3 });
        store.sessions.update(sid, { status: 'stopped' });
        const overrides = { maxPages: 50, requestDelayMs: 0, maxDepth: 99 } as unknown as RuntimeOverrides;
        const s = prepareResume(store, sid, overrides);
        expect(s.options.maxPages).toBe(50);
        expect(s.options.requestDelayMs).toBe(0);
        expect(s.options.maxDepth).toBe(3);
        const stored = store.sessions.get(sid)!.options;
        expect(stored.maxPages).toBe(50);
        expect(stored.maxDepth).toBe(3);
    });

    it('prepareResume throws for an unknown session', () => {
        expect(() => prepareResume(store, 999)).toThrow(/Session 999 not found/);
    });

    it('prepareRestart clears the data, re-seeds the start URL and keeps the id', async () => {
        const sid = makeSession(store, 'https://e.com/');
        seedPages(store, sid, 3);
        const rm = await seedQueue(store, sid, ['https://e.com/a', 'https://e.com/b']);
        rm.dispose();
        store.sessions.update(sid, { status: 'finished', endedAt: Date.now(), stats: { pagesCrawled: 3 } as never });

        const s = prepareRestart(store, sid);
        expect(s.id).toBe(sid);
        expect(s.status).toBe('running');
        expect(s.endedAt).toBeNull();
        expect(s.stats).toBeNull();
        expect(s.ownerPid).toBe(process.pid);
        expect(store.pages.count(sid)).toBe(0);
        expect(queueStates(store, sid)).toEqual({ pending: 1 });
        const row = store.db.prepare('SELECT url FROM queue WHERE session_id = ?').get(sid) as { url: string };
        expect(row.url).toBe('https://e.com/');
    });

    it('prepareRestart removes the session screenshot folder only', () => {
        const a = makeSession(store, 'https://e.com/');
        const b = makeSession(store, 'https://e.com/');
        for (const id of [a, b]) {
            const f = screenshotFile(store.path, id, 'https://e.com/');
            mkdirSync(dirname(f.absolute), { recursive: true });
            writeFileSync(f.absolute, 'png');
        }
        prepareRestart(store, a);
        expect(existsSync(dirname(screenshotFile(store.path, a, 'https://e.com/').absolute))).toBe(false);
        expect(existsSync(screenshotFile(store.path, b, 'https://e.com/').absolute)).toBe(true);
    });

    // Windows has no folder modes, and root ignores them.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('prepareRestart succeeds with a warning when the screenshot folder cannot be removed', () => {
        const sid = makeSession(store, 'https://e.com/');
        seedPages(store, sid, 3);
        const f = screenshotFile(store.path, sid, 'https://e.com/');
        mkdirSync(dirname(f.absolute), { recursive: true });
        writeFileSync(f.absolute, 'png');
        chmodSync(screenshotsRoot(store.path), 0o555);
        const warnings: string[] = [];
        try {
            const session = prepareRestart(store, sid, {}, (w) => warnings.push(w));
            expect(session.status).toBe('running');
            expect(store.pages.count(sid)).toBe(0);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toMatch(new RegExp(`^Could not remove the screenshots of session ${sid}: .*EACCES`));
        } finally {
            chmodSync(screenshotsRoot(store.path), 0o755);
        }
    });

    it('prepareRestart seeds the start URL as the start of a redirect chain and leaves the stored scope host alone', () => {
        const sid = makeSession(store, 'https://e.com/');
        store.sessions.update(sid, { status: 'finished', scopeHost: 'www.e.com' });

        const s = prepareRestart(store, sid);
        expect(s.scopeHost).toBe('www.e.com');
        const row = store.db.prepare('SELECT url, request_json FROM queue WHERE session_id = ?').get(sid) as {
            url: string;
            request_json: string;
        };
        expect(row.url).toBe('https://e.com/');
        expect(JSON.parse(row.request_json).userData).toMatchObject({ startChain: true });
    });

    it('a restarted crawl keeps its stored host in scope and follows the start redirect to its www twin (start chain marked)', async () => {
        const site = await startFixtureSite({
            '/': (req) =>
                req.headers['x-test-host'] === 'example.test'
                    ? { status: 301, headers: { location: 'http://www.example.test/' } }
                    : { body: '<html><body><a href="/linked">x</a></body></html>' },
            '/linked': { body: '<html><body>linked</body></html>' },
        });
        try {
            const client = new HostMapClient({ 'example.test': site.url, 'www.example.test': site.url });
            // The include pattern matches neither the start URL nor www.example.test/: the redirect is followed only
            // because restart marks the start URL as the start of the chain (include never applies there).
            const sid = makeSession(store, 'http://example.test/', { requestDelayMs: 0, respectRobotsTxt: false, include: ['/linked'] });
            store.sessions.update(sid, { status: 'finished', scopeHost: 'stale.example' });

            prepareRestart(store, sid);
            const engine = new CrawlEngine(store, sid, {
                onPagesWritten: () => {}, onStatsUpdate: () => {}, onCrawlComplete: () => {}, onCrawlError: () => {},
            }, { innerHttpClient: client });
            expect(engine.scope.hosts.has('stale.example')).toBe(true);
            await engine.start('resume');

            expect(store.sessions.get(sid)!.scopeHost).toBe('stale.example');
            expect(client.requestsTo('www.example.test')).toEqual(['http://www.example.test/', 'http://www.example.test/linked']);
        } finally {
            await site.close();
        }
    }, 20_000);

    it('prepareRestart is one transaction: a failed re-seed throws and leaves the session untouched', async () => {
        const sid = makeSession(store, 'https://e.com/');
        seedPages(store, sid, 3);
        const rm = await seedQueue(store, sid, ['https://e.com/a', 'https://e.com/b']);
        rm.dispose();
        store.sessions.update(sid, { status: 'finished', endedAt: 123 });
        store.db.exec(
            "CREATE TEMP TRIGGER fail_seed BEFORE INSERT ON queue BEGIN SELECT RAISE(ABORT, 'seed failed'); END",
        );
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            expect(() => prepareRestart(store, sid)).toThrow('seed failed');
            await new Promise((r) => setTimeout(r, 20));
        } finally {
            process.off('unhandledRejection', onUnhandled);
            store.db.exec('DROP TRIGGER fail_seed');
        }
        expect(unhandled).toEqual([]);
        expect(store.db.isTransaction).toBe(false);
        expect(store.pages.count(sid)).toBe(3);
        expect(queueStates(store, sid)).toEqual({ pending: 2 });
        const s = store.sessions.get(sid)!;
        expect(s.status).toBe('finished');
        expect(s.endedAt).toBe(123);
        // The lock taken for the restart is released again.
        expect(s.ownerPid).toBeNull();
        // The url-id cache holds no ids of rolled-back rows: a later restart works.
        const ok = prepareRestart(store, sid);
        expect(ok.status).toBe('running');
        expect(queueStates(store, sid)).toEqual({ pending: 1 });
        expect(store.pages.count(sid)).toBe(0);
    });

    it('recoverFailedStart marks a running session this process left unowned as stopped', () => {
        const sid = makeSession(store, 'https://e.com/'); // created 'running', no lock (engine never started)
        const err = recoverFailedStart(store, sid, new Error('boom'));
        expect(err.message).toBe('boom');
        const s = store.sessions.get(sid)!;
        expect(s.status).toBe('stopped');
        expect(s.ownerPid).toBeNull();
    });

    it('recoverFailedStart releases a lock this process holds and stops the session', () => {
        const sid = makeSession(store, 'https://e.com/');
        store.sessions.acquireLock(sid);
        recoverFailedStart(store, sid, 'not an error');
        const s = store.sessions.get(sid)!;
        expect(s.status).toBe('stopped');
        expect(s.ownerPid).toBeNull();
        expect(s.heartbeatAt).toBeNull();
    });

    it('recoverFailedStart leaves a session another live process won the lock race for', async () => {
        const sid = makeSession(store, 'https://e.com/');
        const otherPid = process.ppid; // alive
        const now = Date.now();
        store.db.prepare('UPDATE sessions SET owner_pid = ?, heartbeat_at = ? WHERE id = ?').run(otherPid, now, sid);
        // The engine's start() rejects because acquireLock loses the race.
        const engine = new CrawlEngine(store, sid, {
            onPagesWritten: () => {},
            onStatsUpdate: () => {},
            onCrawlComplete: () => {},
            onCrawlError: () => {},
        });
        const failure = await engine.start('new').then(() => undefined, (e: unknown) => e);
        expect(failure).toBeInstanceOf(SessionLockedError);
        const err = recoverFailedStart(store, sid, failure);
        expect(err).toBe(failure);
        const s = store.sessions.get(sid)!;
        expect(s.status).toBe('running');
        expect(s.ownerPid).toBe(otherPid);
        expect(s.heartbeatAt).toBe(now);
    });

    it('recoverFailedStart leaves sessions that are not running alone', () => {
        const sid = makeSession(store, 'https://e.com/');
        store.sessions.update(sid, { status: 'finished' });
        recoverFailedStart(store, sid, new Error('x'));
        expect(store.sessions.get(sid)!.status).toBe('finished');
    });

    it('prepareRestart persists runtime overrides but never scope options', () => {
        const sid = makeSession(store, 'https://e.com/', { maxPages: 10, maxDepth: 3 });
        const overrides = { maxPages: 50, maxDepth: 99 } as unknown as RuntimeOverrides;
        const s = prepareRestart(store, sid, overrides);
        expect(s.options.maxPages).toBe(50);
        expect(s.options.maxDepth).toBe(3);
        expect(store.sessions.get(sid)!.options.maxPages).toBe(50);
    });

    it('prepareRestart refuses a session locked by another live process and leaves its data', () => {
        const sid = makeSession(store);
        seedPages(store, sid, 2);
        store.sessions.update(sid, { ownerPid: process.ppid, heartbeatAt: Date.now() });
        expect(() => prepareRestart(store, sid)).toThrow(SessionLockedError);
        expect(store.pages.count(sid)).toBe(2);
    });

    it('hasPendingWork and countPending reflect pending and in-progress queue rows', async () => {
        const sid = makeSession(store);
        expect(hasPendingWork(store, sid)).toBe(false);
        const rm = await seedQueue(store, sid, ['https://e.com/a', 'https://e.com/b']);
        expect(hasPendingWork(store, sid)).toBe(true);
        await rm.fetchNextRequest();
        expect(countPending(store, sid)).toBe(2);
        const r = await rm.fetchNextRequest();
        await rm.markRequestAsHandled(r!);
        store.buffer.flush();
        rm.dispose();
        expect(countPending(store, sid)).toBe(1);
    });
});
