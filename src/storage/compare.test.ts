import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewPage } from '../crawler/types.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { previousSession } from './compare.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

const u = (p: string) => `https://e.com${p}`;

describe('compare', () => {
    let store: Store;
    let base: number;
    let cur: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        base = makeSession(store);
        cur = makeSession(store);
    });

    afterEach(() => store.close());

    // upsert runs the page checks, so each page gets its own page-scope issues (title-too-short for 't', ...).
    const put = (sid: number, path: string, over: Partial<NewPage> = {}) => store.pages.upsert(sid, makeNewPage(u(path), { wordCount: 500, ...over }));

    it('counts added, removed and changed URLs', () => {
        put(base, '/same');
        put(base, '/gone');
        put(base, '/edit', { title: 'Old title' });
        put(cur, '/same');
        put(cur, '/edit', { title: 'New title' });
        put(cur, '/new1');
        put(cur, '/new2');
        expect(store.compare.summary(cur, base)).toMatchObject({ added: 2, removed: 1, changed: 1 });
        expect(store.compare.count(cur, base, 'changes')).toBe(4);
        expect(store.compare.rows(cur, base, 'added', 0, 10).map((r) => r.url)).toEqual([u('/new1'), u('/new2')]);
        expect(store.compare.rows(cur, base, 'removed', 0, 10)).toEqual([
            { kind: 'removed', url: u('/gone'), details: '', issueId: null, issueTitle: null, priority: null },
        ]);
        expect(store.compare.rows(cur, base, 'changes', 1, 2).map((r) => [r.kind, r.url])).toEqual([
            ['added', u('/new2')], ['removed', u('/gone')],
        ]);
    });

    it('lists each changed field in the details', () => {
        put(base, '/p', { statusCode: 200, title: 'A', h1: 'H', wordCount: 812, canonical: '', isIndexable: true });
        put(cur, '/p', {
            statusCode: 404, fetchStatus: 'http-error', title: 'B', h1: 'H', wordCount: 310, canonical: u('/q'), isIndexable: false,
        });
        const [row] = store.compare.rows(cur, base, 'changed', 0, 10);
        expect(row!.details).toBe('status 200→404 · fetch ok→http-error · indexable yes→no · title · canonical · words 812→310');
    });

    it('ignores a word count change under 10% or under 20 words', () => {
        put(base, '/a', { wordCount: 1000 });
        put(cur, '/a', { wordCount: 1090 });
        put(base, '/b', { wordCount: 100 });
        put(cur, '/b', { wordCount: 115 });
        put(base, '/c', { wordCount: 100 });
        put(cur, '/c', { wordCount: 125 });
        expect(store.compare.rows(cur, base, 'changed', 0, 10).map((r) => [r.url, r.details])).toEqual([[u('/c'), 'words 100→125']]);
    });

    it('counts new and fixed issues, with the new issues of type issue by priority', () => {
        put(base, '/a', { statusCode: 404, fetchStatus: 'http-error' });
        put(base, '/b');
        put(cur, '/a');
        put(cur, '/b', { statusCode: 500, fetchStatus: 'http-error' });
        const s = store.compare.summary(cur, base);
        expect(s.newIssues).toBeGreaterThanOrEqual(1);
        expect(s.fixedIssues).toBeGreaterThanOrEqual(1);
        expect(s.newIssuesByPriority.high).toBeGreaterThanOrEqual(1);
        const fresh = store.compare.rows(cur, base, 'new-issues', 0, 50);
        expect(fresh).toContainEqual({ kind: 'new-issue', url: u('/b'), details: '500', issueId: 'response-5xx', issueTitle: expect.any(String), priority: 'high' });
        expect(store.compare.rows(cur, base, 'fixed-issues', 0, 50).map((r) => r.issueId)).toContain('response-4xx');
        expect(store.compare.count(cur, base, 'new-issues')).toBe(s.newIssues);
    });

    it('works against a baseline with no pages or issues', () => {
        put(cur, '/a');
        expect(store.compare.summary(cur, base)).toMatchObject({ added: 1, removed: 0, changed: 0, fixedIssues: 0 });
    });

    it('previousSession picks the latest earlier session with the same start URL and mode, skipping running ones', () => {
        // Sessions are created running; these two have finished.
        store.sessions.update(base, { status: 'finished' });
        store.sessions.update(cur, { status: 'finished' });
        const other = makeSession(store, 'https://other.com/');
        const running = makeSession(store);
        store.sessions.update(running, { status: 'running' });
        const latest = makeSession(store);
        expect(previousSession(store, latest)?.id).toBe(cur);
        expect(previousSession(store, cur)?.id).toBe(base);
        expect(previousSession(store, base)).toBeNull();
        expect(previousSession(store, other)).toBeNull();
    });
});
