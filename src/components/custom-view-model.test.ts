import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { customCell, customColumns, customFilterFor } from './custom-view-model.js';

const options = { ...DEFAULT_CRAWL_OPTIONS, customSearch: ['GTM: contains gtm', 'No GA: !contains ga'], customExtraction: ['Price: text .p'] };

describe('custom view model', () => {
    it('has one column per rule, searches first', () => {
        expect(customColumns(options)).toEqual([
            { name: 'GTM', kind: 'contains' }, { name: 'No GA', kind: '!contains' }, { name: 'Price', kind: 'extraction' },
        ]);
        expect(customColumns(DEFAULT_CRAWL_OPTIONS)).toEqual([]);
    });

    it.each([
        [{ name: 'GTM', kind: 'contains' as const }, 3, 'found (3)'],
        [{ name: 'GTM', kind: 'contains' as const }, 0, 'missing'],
        [{ name: 'No GA', kind: '!contains' as const }, 0, 'ok'],
        [{ name: 'No GA', kind: '!contains' as const }, 2, 'found (2)'],
        [{ name: 'Price', kind: 'extraction' as const }, '$9', '$9'],
        [{ name: 'Price', kind: 'extraction' as const }, '', ''],
        [{ name: 'GTM', kind: 'contains' as const }, '', '?'],
        [{ name: 'GTM', kind: 'contains' as const }, undefined, ''],
    ])('%j %j → %j', (column, value, text) => {
        expect(customCell(column, value)).toBe(text);
    });

    it('maps a column to the filter of its hits', () => {
        expect(customFilterFor({ name: 'GTM', kind: 'contains' })).toEqual({ name: 'GTM', hit: 'count>0' });
        expect(customFilterFor({ name: 'No GA', kind: '!contains' })).toEqual({ name: 'No GA', hit: 'count=0' });
        expect(customFilterFor({ name: 'Price', kind: 'extraction' })).toEqual({ name: 'Price', hit: 'non-empty' });
    });
});
