import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CrawlOptions } from '../crawler/types.js';
import { openDatabase } from './db.js';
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
        expect(repo.get(s.id)?.options).toEqual(options);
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
});
