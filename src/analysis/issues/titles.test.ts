import { describe, expect, it } from 'vitest';
import { NO_AUDIT_FIELDS } from '../../crawler/types.js';
import { makeNewPage } from '../../test-support/pages.js';
import { runPageChecks } from './registry.js';
import type { CheckPage } from './types.js';

const p = (o: Partial<CheckPage> = {}): CheckPage => ({ ...makeNewPage('https://e.com/a'), ...o });
const hit = (id: string, page: CheckPage): string | null | false => {
    const h = runPageChecks(page).find((x) => x.issueId === id);
    return h ? h.detail : false;
};

describe('title, description and heading checks', () => {
    it('measures title length in characters and pixels', () => {
        expect(hit('title-too-long', p({ title: 'x'.repeat(61) }))).toBe('61 chars, 610 px');
        const wide = p({ title: 'W'.repeat(30) });
        expect(hit('title-too-wide', wide)).toBe('30 chars, 566 px');
        expect(hit('title-too-long', wide)).toBe(false);
        expect(hit('title-too-short', wide)).toBe(false);
        expect(hit('title-too-narrow', p({ title: 'i'.repeat(35) }))).toBe('35 chars, 156 px');
        expect(hit('title-too-short', p({ title: 'short' }))).toBe('5 chars, 44 px');
    });

    it('measures descriptions at 14 px', () => {
        expect(hit('description-too-wide', p({ metaDescription: 'W'.repeat(150) }))).toBe('150 chars, 1982 px');
        expect(hit('description-too-long', p({ metaDescription: 'x'.repeat(156) }))).not.toBe(false);
        expect(hit('description-too-short', p({ metaDescription: 'x'.repeat(69) }))).not.toBe(false);
        expect(hit('description-missing', p({ metaDescription: '' }))).toBeNull();
    });

    it('measures the trimmed text and skips empty text for length checks', () => {
        expect(hit('title-too-short', p({ title: '   ' }))).toBe(false);
        expect(hit('title-too-narrow', p({ title: '' }))).toBe(false);
        expect(hit('title-missing', p({ title: '  ' }))).toBeNull();
        expect(hit('title-too-short', p({ title: '  ab  ' }))).toMatch(/^2 chars, /);
    });

    it('applies content checks only to ok pages', () => {
        expect(hit('title-missing', p({ title: '' }))).toBeNull();
        expect(hit('title-missing', p({ fetchStatus: 'redirect', title: '' }))).toBe(false);
        expect(hit('h1-missing', p({ fetchStatus: 'non-html', h1: '' }))).toBe(false);
    });

    it('compares title and H1 after normalizing', () => {
        expect(hit('title-same-as-h1', p({ title: 'Hello  World', h1: 'hello world' }))).toBeNull();
        expect(hit('title-same-as-h1', p({ title: '', h1: '' }))).toBe(false);
    });

    it('reports counts and outside-head flags', () => {
        expect(hit('title-multiple', p({ titleCount: 2 }))).toBe('2 titles');
        expect(hit('title-outside-head', p({ titleOutsideHead: true }))).toBeNull();
        expect(hit('description-multiple', p({ metaDescriptionCount: 3 }))).toBe('3 descriptions');
        expect(hit('description-outside-head', p({ metaDescriptionOutsideHead: true }))).toBeNull();
        expect(hit('title-outside-head', p({ titleOutsideHead: false }))).toBe(false);
    });

    it('checks headings', () => {
        expect(hit('h1-missing', p({ h1: '' }))).toBeNull();
        expect(hit('h1-too-long', p({ h1: 'x'.repeat(71) }))).toBe('71 chars');
        expect(hit('h1-multiple', p({ h1Count: 2 }))).toBe('2 H1s');
        expect(hit('h1-not-first', p({ h1Count: 1, firstHeadingLevel: 3 }))).toBe('first is H3');
        expect(hit('h1-not-first', p({ h1Count: 1, firstHeadingLevel: 1 }))).toBe(false);
        expect(hit('h1-not-first', p({ h1Count: 0, firstHeadingLevel: 2 }))).toBe(false);
        expect(hit('h2-missing', p({ h2Count: 0 }))).toBeNull();
        expect(hit('h2-too-long', p({ h2: 'x'.repeat(71) }))).toBe('71 chars');
        expect(hit('h2-multiple', p({ h2Count: 2 }))).toBe('2 H2s');
    });

    it('raises no count or outside-head issue when the audit fields were not measured (old sessions)', () => {
        const hits = runPageChecks(
            p({ ...NO_AUDIT_FIELDS, title: 'A fine title of a good length', h1: 'x', metaDescription: 'd'.repeat(100) }),
        );
        const unmeasured = [
            'title-multiple',
            'title-outside-head',
            'description-multiple',
            'description-outside-head',
            'h1-multiple',
            'h1-not-first',
            'h2-missing',
            'h2-too-long',
            'h2-multiple',
        ];
        expect(hits.filter((h) => unmeasured.includes(h.issueId))).toEqual([]);
    });
});
