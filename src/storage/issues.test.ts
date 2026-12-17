import { describe, expect, it, vi } from 'vitest';
import { compareIssues, ISSUE_BY_ID, ISSUES } from '../analysis/issues/registry.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

interface IssueRow {
    issue_id: string;
    source: string;
    detail: string | null;
}

function rowsFor(store: Store, sessionId: number, url: string): IssueRow[] {
    const urlId = store.urls.idOf(sessionId, url);
    return store.db
        .prepare('SELECT issue_id, source, detail FROM page_issues WHERE session_id = ? AND url_id = ? ORDER BY issue_id')
        .all(sessionId, urlId ?? -1) as unknown as IssueRow[];
}

describe('IssueRepo', () => {
    it('writes page-scope issues on upsert and replaces them on re-write', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const url = 'https://e.com/a';
        store.pages.upsert(sid, makeNewPage(url, { title: '' }));
        expect(rowsFor(store, sid, url)).toEqual(expect.arrayContaining([{ issue_id: 'title-missing', source: 'page', detail: null }]));

        store.pages.upsert(sid, makeNewPage(url, { title: 'x'.repeat(61) }));
        const rows = rowsFor(store, sid, url);
        expect(rows).toEqual(expect.arrayContaining([{ issue_id: 'title-too-long', source: 'page', detail: '61 chars, 610 px' }]));
        expect(rows.some((r) => r.issue_id === 'title-missing')).toBe(false);
        expect(new Set(rows.map((r) => r.issue_id)).size).toBe(rows.length);
        store.close();
    });

    it('keeps analysis rows when a page is re-written, and never fails on a shared key', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const url = 'https://e.com/a';
        store.pages.upsert(sid, makeNewPage(url));
        const urlId = store.urls.idOf(sid, url)!;
        store.db.exec('BEGIN');
        store.issues.replaceAnalysis(sid, [
            { urlId, issueId: 'title-duplicate', detail: '2 pages' },
            { urlId, issueId: 'title-missing', detail: null },
        ]);
        store.db.exec('COMMIT');

        store.pages.upsert(sid, makeNewPage(url, { title: '' }));
        const rows = rowsFor(store, sid, url);
        expect(rows).toEqual(
            expect.arrayContaining([
                { issue_id: 'title-duplicate', source: 'analysis', detail: '2 pages' },
                { issue_id: 'title-missing', source: 'page', detail: null },
            ]),
        );
        store.close();
    });

    it('insertPageIfAbsent (robots-blocked) also writes its page issues', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const url = 'https://e.com/blocked';
        expect(() =>
            store.pages.insertPageIfAbsent(
                sid,
                makeNewPage(url, { fetchStatus: 'blocked-robots', statusCode: null, title: '', contentType: '' }),
            ),
        ).not.toThrow();
        const rows = rowsFor(store, sid, url);
        expect(rows.filter((r) => !r.issue_id.startsWith('url-'))).toEqual([
            { issue_id: 'response-blocked-robots', source: 'page', detail: null },
        ]);
        store.close();
    });

    it('replaceAnalysis needs a transaction and replaces only analysis rows', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const a = 'https://e.com/a';
        const b = 'https://e.com/b';
        store.pages.upsert(sid, makeNewPage(a, { title: '' }));
        store.pages.upsert(sid, makeNewPage(b));
        const aId = store.urls.idOf(sid, a)!;
        const bId = store.urls.idOf(sid, b)!;

        expect(() => store.issues.replaceAnalysis(sid, [{ urlId: aId, issueId: 'title-duplicate', detail: '2 pages' }])).toThrow(
            /transaction/,
        );
        expect(rowsFor(store, sid, a).some((r) => r.source === 'analysis')).toBe(false);

        store.db.exec('BEGIN');
        store.issues.replaceAnalysis(sid, [
            { urlId: aId, issueId: 'title-duplicate', detail: '2 pages' },
            { urlId: bId, issueId: 'title-duplicate', detail: '2 pages' },
        ]);
        store.db.exec('COMMIT');
        store.db.exec('BEGIN');
        store.issues.replaceAnalysis(sid, [{ urlId: bId, issueId: 'h1-duplicate', detail: '3 pages' }]);
        store.db.exec('COMMIT');

        expect(rowsFor(store, sid, a)).toEqual(expect.arrayContaining([{ issue_id: 'title-missing', source: 'page', detail: null }]));
        expect(rowsFor(store, sid, a).some((r) => r.source === 'analysis')).toBe(false);
        expect(rowsFor(store, sid, b).filter((r) => r.source === 'analysis')).toEqual([
            { issue_id: 'h1-duplicate', source: 'analysis', detail: '3 pages' },
        ]);
        store.close();
    });

    it('counts issues per id, lists a page in compareIssues order, and iterates every row', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const a = 'https://e.com/a';
        const b = 'https://e.com/b';
        store.pages.upsert(sid, makeNewPage(a, { title: '' }));
        store.pages.upsert(sid, makeNewPage(b, { title: '' }));
        const aId = store.urls.idOf(sid, a)!;
        store.db.exec('BEGIN');
        store.issues.replaceAnalysis(sid, [
            { urlId: aId, issueId: 'zz-unknown', detail: 'u' },
            { urlId: aId, issueId: 'title-duplicate', detail: '2 pages' },
        ]);
        store.db.exec('COMMIT');

        const counts = store.issues.counts(sid);
        expect(counts.get('title-missing')).toBe(2);
        expect(counts.get('title-duplicate')).toBe(1);
        expect(counts.get('nope')).toBeUndefined();

        const list = store.issues.forPage(sid, a);
        const ids = list.map((r) => r.issueId);
        expect(ids).toContain('title-missing');
        expect(ids[ids.length - 1]).toBe('zz-unknown');
        const defs = ids.slice(0, -1).map((id) => ISSUE_BY_ID.get(id)!);
        for (let i = 1; i < defs.length; i++) expect(compareIssues(defs[i - 1]!, defs[i]!)).toBeLessThanOrEqual(0);
        expect(list.find((r) => r.issueId === 'title-duplicate')?.detail).toBe('2 pages');
        expect(store.issues.idsForUrl(sid, a)).toEqual(ids);
        expect(store.issues.forPage(sid, 'https://e.com/nope')).toEqual([]);
        expect(store.issues.idsForUrl(sid, 'https://e.com/nope')).toEqual([]);

        const all = [...store.issues.iterateAll(sid, 2)];
        const total = [...counts.values()].reduce((x, y) => x + y, 0);
        expect(all).toHaveLength(total);
        expect(all).toEqual(expect.arrayContaining([{ issueId: 'title-duplicate', url: a, detail: '2 pages' }]));
        expect(all.filter((r) => r.issueId === 'title-missing').map((r) => r.url).sort()).toEqual([a, b]);
        store.close();
    });

    it('forPage orders a high-priority issue before a low one', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        const a = 'https://e.com/a';
        store.pages.upsert(sid, makeNewPage(a));
        const high = ISSUES.find((d) => d.priority === 'high')!;
        const low = ISSUES.find((d) => d.priority === 'low')!;
        store.db.exec('BEGIN');
        store.issues.replaceAnalysis(sid, [
            { urlId: store.urls.idOf(sid, a)!, issueId: low.id, detail: null },
            { urlId: store.urls.idOf(sid, a)!, issueId: high.id, detail: null },
        ]);
        store.db.exec('COMMIT');
        const ids = store.issues.idsForUrl(sid, a);
        expect(ids.indexOf(high.id)).toBeLessThan(ids.indexOf(low.id));
        store.close();
    });

    it('forPage prepares its statement once across calls', () => {
        const store = Store.open(tmpFile());
        const sid = makeSession(store);
        store.pages.upsert(sid, makeNewPage('https://e.com/a'));
        store.pages.upsert(sid, makeNewPage('https://e.com/b'));
        const prepare = vi.spyOn(store.db, 'prepare');
        store.issues.forPage(sid, 'https://e.com/a');
        store.issues.idsForUrl(sid, 'https://e.com/b');
        store.issues.forPage(sid, 'https://e.com/a');
        expect(prepare.mock.calls.filter(([sql]) => sql.includes('FROM page_issues'))).toHaveLength(1);
        store.close();
    });
});
