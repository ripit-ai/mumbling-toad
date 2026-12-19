import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeSession, seedPages } from '../test-support/pages.js';
import { baselineOptions, compareHeader, COMPARE_KINDS } from './compare-view-model.js';

describe('compare view model', () => {
    it('summarises the comparison in the header', () => {
        expect(compareHeader(12, { added: 34, removed: 5, changed: 120, newIssues: 40, fixedIssues: 12, newIssuesByPriority: { high: 1, medium: 0, low: 0 } }))
            .toBe('Compared with #12: +34 added · −5 removed · 120 changed · issues +40 new / −12 fixed');
    });

    it('offers the kinds in order, Changes first', () => {
        expect(COMPARE_KINDS.map((k) => k.id)).toEqual(['changes', 'added', 'removed', 'changed', 'new-issues', 'fixed-issues']);
    });

    describe('baselineOptions', () => {
        let store: Store;
        beforeEach(() => {
            store = Store.open(tmpFile());
        });
        afterEach(() => store.close());

        it('lists the other sessions newest first, with the previous one first and marked', () => {
            const a = makeSession(store);
            const b = makeSession(store);
            const other = makeSession(store, 'https://other.com/');
            const cur = makeSession(store);
            for (const id of [a, b, other]) store.sessions.update(id, { status: 'finished' });
            seedPages(store, b, 3);
            const opts = baselineOptions(store, cur);
            expect(opts.map((o) => o.id)).toEqual([b, other, a]);
            expect(opts[0]!.label).toMatch(new RegExp(`^#${b} · \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d · 3 pages · finished · previous$`));
            expect(opts[1]!.label).toContain('other.com');
            expect(opts.some((o) => o.id === cur)).toBe(false);
        });

        it('caps the list at 15', () => {
            for (let i = 0; i < 20; i++) makeSession(store);
            const cur = makeSession(store);
            expect(baselineOptions(store, cur)).toHaveLength(15);
        });
    });
});
