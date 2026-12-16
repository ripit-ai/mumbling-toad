import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionLockedError } from '../storage/sessions.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { ANALYSES, runAnalyses, type Analysis, type AnalysisProgress } from './index.js';

const E = 'https://e.com';

describe('runAnalyses', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    it('runs redirect chains then inlink counts', () => {
        expect(ANALYSES.map((a) => a.id)).toEqual(['redirect-chains', 'inlink-counts']);
    });

    it('reports progress with index 1 then 2 of 2 and marks the session done', async () => {
        const seen: AnalysisProgress[] = [];
        const before = Date.now();
        await runAnalyses(store, sid, (p) => seen.push(p));
        expect(seen.map((p) => p.index)).toContain(1);
        expect(seen.map((p) => p.index)).toContain(2);
        expect(seen.every((p) => p.total === 2)).toBe(true);
        const firstTwo = seen.findIndex((p) => p.index === 2);
        expect(seen.slice(0, firstTwo).every((p) => p.index === 1)).toBe(true);
        expect(seen.slice(firstTwo).every((p) => p.index === 2)).toBe(true);
        expect(seen[0]).toMatchObject({ index: 1, label: 'Redirect chains' });
        const session = store.sessions.get(sid)!;
        expect(session.analysisStatus).toBe('done');
        expect(session.analysisCompletedAt).toBeGreaterThanOrEqual(before);
    });

    it('flushes the write buffer before analysing', async () => {
        store.buffer.enqueue(() => store.pages.upsert(sid, makeNewPage(`${E}/buffered`)));
        await runAnalyses(store, sid, () => {});
        expect(store.buffer.pending).toBe(0);
        expect(store.pages.getByUrl(sid, `${E}/buffered`)).toMatchObject({ inlinksCount: 0 });
    });

    it('a throwing analysis sets the status to failed and rethrows', async () => {
        const statuses: Array<string | null> = [];
        const boom: Analysis = {
            id: 'boom', label: 'Boom',
            run: async () => {
                statuses.push(store.sessions.get(sid)!.analysisStatus);
                throw new Error('kaput');
            },
        };
        await expect(runAnalyses(store, sid, () => {}, [boom])).rejects.toThrow('kaput');
        expect(statuses).toEqual(['running']);
        expect(store.sessions.get(sid)!.analysisStatus).toBe('failed');
    });

    it('refuses the final status write once another live process has taken the lock over (m1)', async () => {
        const takeover: Analysis = {
            id: 'takeover', label: 'Takeover',
            run: async () => {
                store.db.prepare('UPDATE sessions SET owner_pid = ?, heartbeat_at = ? WHERE id = ?').run(process.ppid, Date.now(), sid);
            },
        };
        await expect(runAnalyses(store, sid, () => {}, [takeover])).rejects.toBeInstanceOf(SessionLockedError);
        // Neither 'done' nor 'failed' landed on the session the other process now owns.
        expect(store.sessions.get(sid)!.analysisStatus).toBe('running');
        expect(store.db.isTransaction).toBe(false);
    });

    it('stops before the next analysis when the signal is aborted', async () => {
        const lost = new AbortController();
        const ran: string[] = [];
        const first: Analysis = { id: 'first', label: 'First', run: async () => { ran.push('first'); lost.abort(); } };
        const second: Analysis = { id: 'second', label: 'Second', run: async () => { ran.push('second'); } };
        await expect(runAnalyses(store, sid, () => {}, [first, second], lost.signal)).rejects.toThrow();
        expect(ran).toEqual(['first']);
        expect(store.sessions.get(sid)!.analysisStatus).toBe('failed');
    });

    it('refuses a session locked by another live process and writes nothing', async () => {
        store.db.prepare('UPDATE sessions SET owner_pid = ?, heartbeat_at = ? WHERE id = ?').run(process.ppid, Date.now(), sid);
        let ran = false;
        const probe: Analysis = { id: 'probe', label: 'Probe', run: async () => { ran = true; } };
        await expect(runAnalyses(store, sid, () => {}, [probe])).rejects.toBeInstanceOf(SessionLockedError);
        expect(ran).toBe(false);
        expect(store.sessions.get(sid)!.analysisStatus).toBeNull();
    });
});
