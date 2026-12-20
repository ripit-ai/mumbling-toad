import { describe, expect, it } from 'vitest';
import { tabLineStatus } from './tab-line.js';

const title = (id: string) => id;

describe('tabLineStatus', () => {
    it('names the filters, the sort and the key that clears them', () => {
        expect(tabLineStatus({ folder: 'https://e.com/blog/', sort: 'title' }, title)).toMatch(/^filter: In \/blog\/ {2}sort: .* {2}x clear$/);
        expect(tabLineStatus({}, title)).toBe('');
    });

    it('keeps the key when there is too little room for the rest', () => {
        const cut = tabLineStatus({ folder: 'https://e.com/a-very-long-folder-name/' }, title, 24);
        expect(cut).toBe('filter: In /a-…  x clear');
        expect(cut).toHaveLength(24);
        expect(tabLineStatus({ folder: 'https://e.com/a-very-long-folder-name/' }, title, 5)).toBe('filt…');
        expect(tabLineStatus({ sort: 'title' }, title, 6)).toBe('sort:…');
    });
});
