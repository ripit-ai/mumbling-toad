import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

describe('CustomRepo', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, 'https://e.com/', { customSearch: ['GTM: contains gtm', 'No GA: !contains ga'], customExtraction: ['Price: text .p'] });
        const put = (path: string, custom: Record<string, string | number> | null) =>
            store.pages.upsert(sid, makeNewPage(`https://e.com${path}`, { custom }));
        put('/a', { GTM: 1, 'No GA': 0, Price: '$9' });
        put('/b', { GTM: 0, 'No GA': 2, Price: '' });
        put('/c', null);
        put('/d', { GTM: 3, 'No GA': 0, Price: '$1' });
    });

    afterEach(() => store.close());

    it('lists pages with custom values in crawl order', () => {
        expect(store.custom.count(sid)).toBe(3);
        expect(store.custom.window(sid, 1, 5)).toEqual([
            { url: 'https://e.com/b', values: { GTM: 0, 'No GA': 2, Price: '' } },
            { url: 'https://e.com/d', values: { GTM: 3, 'No GA': 0, Price: '$1' } },
        ]);
    });

    it('filters to the pages where a rule hits', () => {
        const urls = (f: Parameters<Store['custom']['window']>[3]) => store.custom.window(sid, 0, 10, f).map((r) => r.url.slice(-2));
        expect(urls({ name: 'GTM', hit: 'count>0' })).toEqual(['/a', '/d']);
        expect(urls({ name: 'No GA', hit: 'count=0' })).toEqual(['/a', '/d']);
        expect(urls({ name: 'Price', hit: 'non-empty' })).toEqual(['/a', '/d']);
        expect(store.custom.count(sid, { name: 'GTM', hit: 'count>0' })).toBe(2);
    });

    it('iterates every row for exports', () => {
        expect([...store.custom.iterate(sid, 2)].map((r) => r.url)).toEqual(['https://e.com/a', 'https://e.com/b', 'https://e.com/d']);
    });
});
