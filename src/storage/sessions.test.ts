import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { CrawlOptions } from '../crawler/types.js';
import { openDatabase } from './db.js';
import { tmpFile } from './test-helpers.js';
import { SessionLockedError, SessionRepo } from './sessions.js';

const options = { startUrl: 'https://example.com', maxPages: 10 } as unknown as CrawlOptions;
const input = { startUrl: 'https://example.com', options, appVersion: '1.0.0', crawleeVersion: '3.0.0' };

describe('SessionRepo', () => {
    let db: DatabaseSync;
    beforeEach(() => {
        db = openDatabase(':memory:');
    });

    it('creates running sessions with round-tripped options', () => {
        const repo = new SessionRepo(db);
        const s = repo.create(input);
        expect(s.status).toBe('running');
        // Stored options are read over the defaults, so fields added later get their default value.
        expect(repo.get(s.id)?.options).toEqual({ ...DEFAULT_CRAWL_OPTIONS, ...options });
    });

    it('defaults robotsUserAgent for sessions stored before it existed', () => {
        const repo = new SessionRepo(db);
        const older: Partial<CrawlOptions> = { ...DEFAULT_CRAWL_OPTIONS, userAgent: 'OldBot/1.0' };
        delete older.robotsUserAgent;
        const s = repo.create({ ...input, options: older as CrawlOptions });
        const read = repo.get(s.id)!.options;
        expect(read.robotsUserAgent).toBe('MumblingToad');
        expect(read.userAgent).toBe('OldBot/1.0');
    });

    it('defaults respectMetaRobots to true for sessions stored before it existed', () => {
        const repo = new SessionRepo(db);
        const s = repo.create(input);
        db.prepare('UPDATE sessions SET options_json = ? WHERE id = ?').run(JSON.stringify({ maxPages: 7, respectRobotsTxt: false }), s.id);
        const read = repo.get(s.id)!.options;
        expect(read.respectMetaRobots).toBe(true);
        expect(read.respectRobotsTxt).toBe(false);
    });

    it('defaults browser options for sessions stored before they existed', () => {
        const repo = new SessionRepo(db);
        const s = repo.create(input);
        db.prepare('UPDATE sessions SET options_json = ? WHERE id = ?').run(JSON.stringify({ maxPages: 7 }), s.id);
        const read = repo.get(s.id)!.options;
        expect(read.maxPages).toBe(7);
        expect(read.blockAssets).toBe(false);
        expect(read.renderWaitMs).toBe(5000);
        expect(read.screenshots).toBe('off');
        expect(read.viewport).toEqual({ preset: 'medium-desktop', width: 1366, height: 768 });
    });

    it('lists newest first', () => {
        const repo = new SessionRepo(db);
        const a = repo.create(input);
        const b = repo.create(input);
        expect(repo.list().map((s) => s.id)).toEqual([b.id, a.id]);
    });

    it('refuses a lock held by another live pid with a fresh heartbeat', () => {
        const repo = new SessionRepo(db, () => true);
        const s = repo.create(input);
        const now = Date.now();
        repo.update(s.id, { ownerPid: 999_999, heartbeatAt: now - 1000 });
        try {
            repo.acquireLock(s.id, now);
            expect.unreachable();
        } catch (e) {
            expect(e).toBeInstanceOf(SessionLockedError);
            expect((e as SessionLockedError).ownerPid).toBe(999_999);
        }
    });

    it('lockedBy reports the live owner pid of a fresh lock, and null otherwise', () => {
        const repo = new SessionRepo(db, (pid) => pid === 999_999);
        const s = repo.create(input);
        const now = Date.now();
        expect(repo.lockedBy(repo.get(s.id)!, now)).toBeNull();
        repo.update(s.id, { ownerPid: 999_999, heartbeatAt: now - 1000 });
        expect(repo.lockedBy(repo.get(s.id)!, now)).toBe(999_999);
        expect(repo.lockedBy(repo.get(s.id)!, now + 31_000)).toBeNull();
        repo.update(s.id, { ownerPid: 123_456, heartbeatAt: now });
        expect(repo.lockedBy(repo.get(s.id)!, now)).toBeNull();
        repo.update(s.id, { ownerPid: process.pid, heartbeatAt: now });
        expect(repo.lockedBy(repo.get(s.id)!, now)).toBeNull();
    });

    it('takes over a stale lock', () => {
        const repo = new SessionRepo(db, () => true);
        const s = repo.create(input);
        const now = Date.now();
        repo.update(s.id, { ownerPid: 999_999, heartbeatAt: now - 31_000 });
        repo.acquireLock(s.id, now);
        expect(repo.get(s.id)?.ownerPid).toBe(process.pid);
    });

    it('takes over a lock held by a dead pid', () => {
        const repo = new SessionRepo(db, () => false);
        const s = repo.create(input);
        const now = Date.now();
        repo.update(s.id, { ownerPid: 999_999, heartbeatAt: now - 1000 });
        repo.acquireLock(s.id, now);
        expect(repo.get(s.id)?.ownerPid).toBe(process.pid);
    });

    it('heartbeat and releaseLock update ownership', () => {
        const repo = new SessionRepo(db);
        const s = repo.create(input);
        const now = Date.now();
        repo.acquireLock(s.id, now);
        repo.heartbeat(s.id, now + 5);
        expect(repo.get(s.id)?.heartbeatAt).toBe(now + 5);
        repo.releaseLock(s.id);
        expect(repo.get(s.id)?.ownerPid).toBeNull();
    });

    it('heartbeat only refreshes a lock this process owns, and reports whether it did', () => {
        const owner = new SessionRepo(db, () => true, 111);
        const other = new SessionRepo(db, () => true, 222);
        const s = owner.create(input);
        const t = Date.now();
        owner.acquireLock(s.id, t);
        expect(other.heartbeat(s.id, t + 1)).toBe(false);
        const beat = () => db.prepare('SELECT owner_pid, heartbeat_at FROM sessions WHERE id = ?').get(s.id);
        expect(beat()).toEqual({ owner_pid: 111, heartbeat_at: t });
        expect(owner.heartbeat(s.id, t + 2)).toBe(true);
        expect(beat()).toEqual({ owner_pid: 111, heartbeat_at: t + 2 });
        // Another process took the (stale) lock over: the original owner's heartbeat no longer lands.
        other.acquireLock(s.id, t + 2 + 31_000);
        expect(owner.heartbeat(s.id, t + 2 + 31_001)).toBe(false);
        expect(beat()).toEqual({ owner_pid: 222, heartbeat_at: t + 2 + 31_000 });
    });

    it('releaseLock only clears a lock this process owns', () => {
        const owner = new SessionRepo(db, () => true, 111);
        const other = new SessionRepo(db, () => true, 222);
        const s = owner.create(input);
        owner.acquireLock(s.id);
        other.releaseLock(s.id);
        expect(owner.get(s.id)?.ownerPid).toBe(111);
        expect(owner.get(s.id)?.heartbeatAt).not.toBeNull();
        owner.releaseLock(s.id);
        expect(owner.get(s.id)?.ownerPid).toBeNull();
    });

    it('reconcileStale marks stale running sessions interrupted', () => {
        const repo = new SessionRepo(db, () => true);
        const s = repo.create(input);
        const now = Date.now();
        repo.update(s.id, { ownerPid: 999_999, heartbeatAt: now - 31_000 });
        repo.reconcileStale(now);
        const got = repo.get(s.id);
        expect(got?.status).toBe('interrupted');
        expect(got?.ownerPid).toBeNull();
    });

    it('never changes finished sessions', () => {
        const repo = new SessionRepo(db, () => false);
        const s = repo.create(input);
        repo.update(s.id, { status: 'finished', ownerPid: 999_999, heartbeatAt: 1 });
        repo.reconcileStale(Date.now());
        expect(repo.get(s.id)?.status).toBe('finished');
    });

    it('deletes sessions', () => {
        const repo = new SessionRepo(db);
        const s = repo.create(input);
        repo.delete(s.id);
        expect(repo.get(s.id)).toBeUndefined();
    });

    it('refuses a second repo on the same file once the first holds the lock', () => {
        const file = tmpFile();
        const db1 = openDatabase(file);
        const db2 = openDatabase(file);
        const repo1 = new SessionRepo(db1, () => true, 111);
        const repo2 = new SessionRepo(db2, () => true, 222);
        const s = repo1.create(input);
        const now = Date.now();
        repo1.acquireLock(s.id, now);
        expect(() => repo2.acquireLock(s.id, now)).toThrow(SessionLockedError);
        expect(repo2.get(s.id)?.ownerPid).toBe(111);
        db1.close();
        db2.close();
    });

    it('reconcileStale does not clobber a heartbeat that lands after its read', () => {
        const file = tmpFile();
        const db1 = openDatabase(file);
        const db2 = openDatabase(file);
        const other = new SessionRepo(db2, () => true, 222);
        // isAlive runs after the stale read and before the update: simulate the owner heartbeating then.
        const repo = new SessionRepo(db1, () => {
            other.heartbeat(s.id, Date.now());
            return false;
        }, 111);
        const s = repo.create(input);
        repo.update(s.id, { ownerPid: 222, heartbeatAt: Date.now() - 31_000 });
        repo.reconcileStale(Date.now());
        const got = other.get(s.id);
        expect(got?.status).toBe('running');
        expect(got?.ownerPid).toBe(222);
        db1.close();
        db2.close();
    });
});
