import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewPage } from '../crawler/types.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { kindCount, previousSession } from './compare.js';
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

    it('iterates every row of a kind in the same order as rows(), in one pass', () => {
        put(base, '/gone');
        put(base, '/edit', { title: 'Old title' });
        put(cur, '/edit', { title: 'New title' });
        put(cur, '/new', { statusCode: 404, fetchStatus: 'http-error' });
        for (const kind of ['changes', 'added', 'removed', 'changed', 'new-issues', 'fixed-issues'] as const) {
            expect([...store.compare.iterate(cur, base, kind)]).toEqual(store.compare.rows(cur, base, kind, 0, 1000));
        }
    });

    it('reads a changes window from given part counts, and counts each kind from a summary', () => {
        put(base, '/gone');
        put(cur, '/new');
        const s = store.compare.summary(cur, base);
        expect(kindCount(s, 'changes')).toBe(2);
        expect(kindCount(s, 'removed')).toBe(1);
        expect(kindCount(s, 'new-issues')).toBe(s.newIssues);
        // With counts saying there are no added rows, the window starts at the removed ones (nothing re-counted).
        expect(store.compare.rows(cur, base, 'changes', 0, 10, { added: 0, removed: 1, changed: 0 }).map((r) => r.kind)).toEqual(['removed']);
    });

    it('works against a baseline with no pages or issues', () => {
        put(cur, '/a');
        expect(store.compare.summary(cur, base)).toMatchObject({ added: 1, removed: 0, changed: 0, fixedIssues: 0 });
    });

    it('previousSession prefers a finished, analysed session over a later stopped or unanalysed one', () => {
        store.sessions.update(base, { status: 'finished', analysisStatus: 'done' });
        store.sessions.update(cur, { status: 'stopped' });
        const latest = makeSession(store);
        expect(previousSession(store, latest)?.id).toBe(base);
        store.sessions.update(base, { analysisStatus: null });
        // No complete session: the latest usable one, still.
        expect(previousSession(store, latest)?.id).toBe(cur);
    });

    it('leaves out duplicate-content issues when the baseline has no content hashes (crawled before they existed)', () => {
        put(base, '/a', { contentHash: null });
        put(cur, '/a', { contentHash: 'h' });
        put(cur, '/b', { contentHash: 'h' });
        const urlId = (p: string) => store.urls.idOf(cur, u(p))!;
        store.db.exec('BEGIN');
        store.issues.insertAnalysis(cur, [
            { urlId: urlId('/a'), issueId: 'content-exact-duplicate', detail: '2 pages' },
            { urlId: urlId('/b'), issueId: 'content-exact-duplicate', detail: '2 pages' },
        ]);
        store.db.exec('COMMIT');
        expect(store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId)).not.toContain('content-exact-duplicate');
        expect(store.compare.summary(cur, base).newIssues).toBe(store.compare.count(cur, base, 'new-issues'));
    });

    it('leaves out social and uncrawlable-link issues when the baseline was crawled before those checks', () => {
        const empty = { ogTitle: '', ogDescription: '', ogImage: '', ogUrl: '', ogType: '', twitterCard: '', twitterTitle: '', twitterDescription: '', twitterImage: '' };
        put(base, '/a', { social: null, uncrawlableLinks: null });
        put(cur, '/a', { social: empty, uncrawlableLinks: { count: 2, samples: [] } });
        const before = store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId);
        expect(before).not.toContain('social-og-image-missing');
        expect(before).not.toContain('links-uncrawlable');
        put(base, '/a', { social: { ...empty, ogImage: 'https://e.com/i.png' }, uncrawlableLinks: { count: 0, samples: [] } });
        const after = store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId);
        expect(after).toEqual(expect.arrayContaining(['social-og-image-missing', 'links-uncrawlable']));
    });

    it('leaves out hreflang and structured data issues when the baseline was crawled before those checks', () => {
        const sd = { types: [], jsonLdBlocks: 0, errors: [], microdata: 0 };
        put(base, '/a', { hreflang: null, structured: null });
        put(cur, '/a', { hreflang: [{ code: 'fr', url: u('/fr'), source: 'html' as const }], structured: sd });
        const before = store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId);
        expect(before).not.toContain('structured-none');
        expect(before).not.toContain('hreflang-missing-self');
        put(base, '/a', { hreflang: [], structured: { ...sd, types: ['WebPage'], jsonLdBlocks: 1 } });
        const after = store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId);
        expect(after).toEqual(expect.arrayContaining(['structured-none', 'hreflang-missing-self']));
    });

    it('leaves out performance issues when the baseline was crawled before those checks', () => {
        const ids = ['performance-slow-response', 'performance-large-html'];
        put(base, '/a', { ttfbMs: null, htmlBytes: null });
        put(cur, '/a', { ttfbMs: 2_000, htmlBytes: 3 * 1024 * 1024 });
        const newIds = () => store.compare.rows(cur, base, 'new-issues', 0, 50).map((r) => r.issueId);
        for (const id of ids) expect(newIds()).not.toContain(id);
        put(base, '/a', { ttfbMs: 10, htmlBytes: 10 });
        expect(newIds()).toEqual(expect.arrayContaining(ids));
    });

    it('compares accessibility issues only where the same checks ran in both crawls', () => {
        const found = (engine: 'axe' | 'html', ...rules: string[]) => ({ accessibility: { engine, violations: rules.map((rule) => ({ rule, count: 1, samples: [] })) } });
        const ids = (kind: 'new-issues' | 'fixed-issues') =>
            store.compare.rows(cur, base, kind, 0, 50).map((r) => r.issueId).filter((id) => id!.startsWith('a11y-')).sort();
        put(base, '/a', { accessibility: null });
        put(cur, '/a', found('axe', 'label', 'color-contrast'));
        expect(ids('new-issues')).toEqual([]);
        // The two look differently even at a missing label: the HTML alone doesn't show what a stylesheet hides.
        put(base, '/a', found('html'));
        expect(ids('new-issues')).toEqual([]);
        put(base, '/a', found('axe'));
        expect(ids('new-issues')).toEqual(['a11y-color-contrast', 'a11y-label']);
        // And the other way round: nothing was fixed by switching axe off.
        put(base, '/a', found('axe', 'label', 'color-contrast'));
        put(cur, '/a', found('html'));
        expect(ids('fixed-issues')).toEqual([]);
        put(base, '/a', found('html', 'label'));
        expect(ids('fixed-issues')).toEqual(['a11y-label']);
        put(base, '/a', found('axe', 'label', 'color-contrast'));
        put(cur, '/a', found('axe'));
        expect(ids('fixed-issues')).toEqual(['a11y-color-contrast', 'a11y-label']);
        for (const kind of ['new-issues', 'fixed-issues'] as const) expect(store.compare.count(cur, base, kind)).toBe(store.compare.rows(cur, base, kind, 0, 50).length);
    });

    it('compares spelling only when both crawls checked it', () => {
        const found = { spelling: { language: 'en', total: 1, words: [{ word: 'teh', count: 1, suggestion: 'the' }] } };
        const has = (kind: 'new-issues' | 'fixed-issues') => store.compare.rows(cur, base, kind, 0, 50).some((r) => r.issueId === 'content-spelling');
        put(base, '/a', { spelling: null });
        put(cur, '/a', found);
        expect(has('new-issues')).toBe(false);
        put(base, '/a', { spelling: { language: 'en', total: 0, words: [] } });
        expect(has('new-issues')).toBe(true);
        put(base, '/a', found);
        put(cur, '/a', { spelling: null });
        expect(has('fixed-issues')).toBe(false);
        put(cur, '/a', { spelling: { language: 'en', total: 0, words: [] } });
        expect(has('fixed-issues')).toBe(true);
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
