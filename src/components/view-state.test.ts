import { describe, expect, it } from 'vitest';
import type { PageQuery } from '../storage/page-query.js';
import {
    applyQuickFilter,
    canFollow,
    clearFilters,
    editLine,
    EXPORT_CHOICES,
    filterChain,
    nextSort,
    pagesExportMessage,
    QUICK_FILTERS,
    SORT_KEYS,
    sortLabel,
    viewForKey,
} from './view-state.js';

describe('view state', () => {
    it('stacks one quick filter per dimension; All clears only quick filters', () => {
        let q = applyQuickFilter({ search: 'x', issueId: 'h1-missing' }, '4xx');
        q = applyQuickFilter(applyQuickFilter(q, 'non-indexable'), 'html');
        expect(q).toEqual({ search: 'x', issueId: 'h1-missing', statusClass: '4xx', indexable: false, html: true });
        expect(applyQuickFilter(q, '2xx').statusClass).toBe('2xx');
        expect(applyQuickFilter(q, 'no-response').statusClass).toBe('none');
        expect(applyQuickFilter(q, 'all')).toEqual({ search: 'x', issueId: 'h1-missing' });
    });
    it('cycles sort: crawl order → each column asc then desc → crawl order', () => {
        const keys = ['url', 'title'] as const;
        const seen = [] as PageQuery[];
        let q: PageQuery = {};
        for (let i = 0; i < 5; i++) {
            q = nextSort(q, keys);
            seen.push(q);
        }
        expect(seen.map((s) => `${s.sort ?? 'seq'}:${s.dir ?? 'asc'}`)).toEqual(['url:asc', 'url:desc', 'title:asc', 'title:desc', 'seq:asc']);
    });
    it('allows follow only in ascending crawl order (Review Focus 4)', () => {
        expect(canFollow({ statusClass: '4xx', search: 'a' })).toBe(true);
        expect(canFollow({ sort: 'title' })).toBe(false);
        expect(canFollow({ sort: 'seq', dir: 'desc' })).toBe(false);
    });
    it('clears search, quick filters and issue but keeps the sort', () => {
        expect(clearFilters({ search: 'a', statusClass: '5xx', indexable: true, html: false, issueId: 'x', imageUrl: 'u', sort: 'title', dir: 'desc' }))
            .toEqual({ sort: 'title', dir: 'desc' });
    });
    it('describes the filter chain and sort', () => {
        expect(filterChain({ statusClass: '4xx', indexable: true, search: 'blog', issueId: 'response-4xx' }, () => '4xx client error'))
            .toEqual(['4xx', 'Indexable', '"blog"', '4xx client error']);
        expect(filterChain({ imageUrl: 'https://e.com/a.png' }, (id) => id)).toEqual(['Image https://e.com/a.png']);
        expect(filterChain({ folder: 'https://e.com/blog/' }, (id) => id)).toEqual(['In /blog/']);
        expect(filterChain({ folder: 'https://e.com/' }, (id) => id)).toEqual(['In https://e.com/']);
        expect(clearFilters({ folder: 'https://e.com/blog/', sort: 'url' })).toEqual({ sort: 'url' });
        expect(sortLabel({ sort: 'title', dir: 'desc' })).toBe('Title ↓');
        expect(sortLabel({})).toBeNull();
    });
    it('edits a line and maps view keys', () => {
        expect(editLine('ab', 'c', {})).toBe('abc');
        expect(editLine('ab', '', { backspace: true })).toBe('a');
        expect(editLine('ab', '\u001b[A', {})).toBe('ab'); // control input ignored
        expect(viewForKey('2')).toBe('issues');
        expect(viewForKey('3')).toBe('images');
        expect(viewForKey('4')).toBe('custom');
        expect(viewForKey('5')).toBe('compare');
        expect(viewForKey('6')).toBe('structure');
        expect(viewForKey('7')).toBeNull();
    });
    it('lists the quick filters in spec order and sorts over every column, linkScore included', () => {
        expect(QUICK_FILTERS.map((f) => f.label)).toEqual(
            ['All', '2xx', '3xx', '4xx', '5xx', 'No response', 'Indexable', 'Non-indexable', 'HTML', 'Non-HTML'],
        );
        expect(SORT_KEYS[0]).toBe('url');
        expect(SORT_KEYS).toContain('linkScore');
        expect(filterChain({ statusClass: 'none', indexable: false, html: false }, (id) => id)).toEqual(['No response', 'Non-indexable', 'Non-HTML']);
    });

    it('lists the E menu exports in order', () => {
        expect(EXPORT_CHOICES.map((c) => c.label)).toEqual([
            'Full pages CSV + JSON',
            'All issues CSV',
            'Images CSV',
            'Sitemaps CSV',
            'XML sitemap (indexable pages)',
            'Broken links CSV',
            'Redirect chains CSV',
            'Issues summary (Markdown)',
            'Custom search and extraction CSV',
            'Accessibility CSV',
            'Site structure (HTML)',
            'Link graph (GraphML)',
            'Spelling CSV',
        ]);
    });

    it('names the row count in the Pages export message only for a non-default query', () => {
        expect(pagesExportMessage('e.csv', {}, 10)).toBe('Exported to e.csv');
        expect(pagesExportMessage('e.csv', { statusClass: '4xx' }, 3)).toBe('Exported 3 rows to e.csv');
        expect(pagesExportMessage('e.csv', { statusClass: '4xx' }, 1)).toBe('Exported 1 row to e.csv');
        expect(pagesExportMessage('e.csv', { statusClass: '4xx' }, 0)).toBe('Exported 0 rows to e.csv');
        expect(pagesExportMessage('e.csv', { sort: 'title', dir: 'asc' }, 10)).toBe('Exported 10 rows to e.csv');
    });
});
