import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from './db.js';
import { WriteBuffer } from './write-buffer.js';

describe('WriteBuffer', () => {
    let db: DatabaseSync;
    beforeEach(() => {
        db = openDatabase(':memory:');
        db.exec('CREATE TABLE t (v INTEGER)');
    });
    afterEach(() => vi.useRealTimers());
    const count = () => (db.prepare('SELECT COUNT(*) n FROM t').get() as { n: number }).n;
    const ins = (v: number) => () => void db.prepare('INSERT INTO t VALUES (?)').run(v);

    it('flushes all ops in one transaction', () => {
        const buf = new WriteBuffer(db, { maxOps: 100 });
        const seen: boolean[] = [];
        buf.enqueue(() => seen.push(db.isTransaction));
        buf.enqueue(ins(1));
        buf.enqueue(ins(2));
        expect(count()).toBe(0);
        expect(buf.pending).toBe(3);
        buf.flush();
        expect(count()).toBe(2);
        expect(seen).toEqual([true]);
        expect(buf.pending).toBe(0);
    });

    it('rolls back and rethrows when an op fails', () => {
        const buf = new WriteBuffer(db, { maxOps: 100 });
        buf.enqueue(ins(1));
        buf.enqueue(ins(2));
        buf.enqueue(() => {
            throw new Error('boom');
        });
        expect(() => buf.flush()).toThrow('boom');
        expect(count()).toBe(0);
        expect(db.isTransaction).toBe(false);
    });

    it('auto-flushes at maxOps', () => {
        const buf = new WriteBuffer(db, { maxOps: 2 });
        buf.enqueue(ins(1));
        expect(count()).toBe(0);
        buf.enqueue(ins(2));
        expect(count()).toBe(2);
    });

    it('flushes on a timer', () => {
        vi.useFakeTimers();
        const buf = new WriteBuffer(db, { flushMs: 20, maxOps: 100 });
        buf.start();
        buf.enqueue(ins(1));
        vi.advanceTimersByTime(25);
        expect(count()).toBe(1);
        buf.stop();
    });

    it('refuses to flush inside an open transaction', () => {
        const buf = new WriteBuffer(db);
        buf.enqueue(ins(1));
        db.exec('BEGIN');
        expect(() => buf.flush()).toThrow(/transaction/);
        db.exec('ROLLBACK');
        expect(buf.pending).toBe(1);
    });

    it('keeps the batch when BEGIN fails', () => {
        const buf = new WriteBuffer(db);
        buf.enqueue(ins(1));
        const spy = vi.spyOn(db, 'exec').mockImplementationOnce(() => {
            throw new Error('database is locked');
        });
        expect(() => buf.flush()).toThrow('locked');
        spy.mockRestore();
        expect(buf.pending).toBe(1);
        buf.flush();
        expect(count()).toBe(1);
    });

    it('calls onRollback when a batch rolls back', () => {
        const onRollback = vi.fn();
        const buf = new WriteBuffer(db, { onRollback });
        buf.enqueue(() => {
            throw new Error('x');
        });
        expect(() => buf.flush()).toThrow('x');
        expect(onRollback).toHaveBeenCalledOnce();
    });

    it('notifies registered rollback listeners until they unsubscribe', () => {
        const opt = vi.fn();
        const a = vi.fn();
        const b = vi.fn();
        const buf = new WriteBuffer(db, { onRollback: opt });
        buf.onRollback(a);
        const offB = buf.onRollback(b);
        const fail = () =>
            buf.enqueue(() => {
                throw new Error('x');
            });
        fail();
        expect(() => buf.flush()).toThrow('x');
        offB();
        fail();
        expect(() => buf.flush()).toThrow('x');
        expect(opt).toHaveBeenCalledTimes(2);
        expect(a).toHaveBeenCalledTimes(2);
        expect(b).toHaveBeenCalledOnce();
    });

    it('notifies flush listeners after a commit with the number of ops written', () => {
        const buf = new WriteBuffer(db);
        const seen: number[] = [];
        const off = buf.onFlush((n) => seen.push(n));
        buf.flush(); // empty: no notification
        buf.enqueue(() => {});
        buf.enqueue(() => {});
        buf.flush();
        buf.enqueue(() => {
            throw new Error('x');
        });
        expect(() => buf.flush()).toThrow('x'); // rolled back: no notification
        off();
        buf.enqueue(() => {});
        buf.flush();
        expect(seen).toEqual([2]);
    });

    it('routes timer-flush errors to registered error listeners instead of throwing', async () => {
        const buf = new WriteBuffer(db, { flushMs: 5 });
        const errors: unknown[] = [];
        const off = buf.onError((e) => errors.push(e));
        buf.enqueue(() => {
            throw new Error('timer boom');
        });
        buf.start();
        await new Promise((r) => setTimeout(r, 30));
        buf.stop();
        off();
        expect(errors).toHaveLength(1);
        expect((errors[0] as Error).message).toBe('timer boom');
    });
});
