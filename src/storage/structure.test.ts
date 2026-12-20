import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import type { NewPage } from '../crawler/types.js';
import { Store } from './store.js';

describe('StructureRepo', () => {
    let store: Store;
    let id: number;
    beforeEach(() => {
        store = Store.open(':memory:');
        id = makeSession(store);
    });
    afterEach(() => store.close());

    const put = (...urls: string[]) => {
        for (const url of urls) store.pages.upsert(id, makeNewPage(url));
    };
    /** `name urls`, folders and pages alike. */
    const names = (folder: string | null, limit = 50) => store.structure.children(id, folder, limit).entries.map((e) => `${e.name} ${e.urls}`);

    it('starts with the origins, the largest first', () => {
        put('https://e.com/', 'https://e.com/a', 'http://e.com/', 'https://e.com:8443/x/y', 'https://xn--bcher-kva.example/z', 'https://e.com/b?u=http://x.y/');
        expect(names(null)).toEqual(['https://e.com/ 3', 'http://e.com/ 1', 'https://e.com:8443/ 1', 'https://xn--bcher-kva.example/ 1']);
        expect(store.structure.children(id, null, 50).entries[0]).toMatchObject({ url: 'https://e.com/', isFolder: true });
    });

    it('lists folders, largest first, then pages by address', () => {
        put('https://e.com/', 'https://e.com/z', 'https://e.com/about', 'https://e.com/blog', 'https://e.com/blog/', 'https://e.com/blog/1', 'https://e.com/blog/2020/1',
            'https://e.com/a/1', 'https://e.com/shop/1', 'https://e.com/shop/2');
        expect(names('https://e.com/')).toEqual(['blog/ 3', 'shop/ 2', 'a/ 1', './ 1', 'about 1', 'blog 1', 'z 1']);
        expect(names('https://e.com/blog/')).toEqual(['2020/ 1', './ 1', '1 1']);
        expect(store.structure.children(id, 'https://e.com/blog/', 50).entries.map((e) => [e.url, e.isFolder])).toEqual([
            ['https://e.com/blog/2020/', true], ['https://e.com/blog/', false], ['https://e.com/blog/1', false],
        ]);
    });

    it('cuts folders at the path only, and takes every character as it is', () => {
        put('https://e.com/s?p=a/b', 'https://e.com/s?p=a/c', 'https://e.com/%/x', 'https://e.com/_/x', 'https://e.com/a-b/x', 'https://e.com/a/x', 'https://e.com/A/x',
            'https://e.com/a//x', 'https://e.com/%F0%9F%90%B8/x', "https://e.com/it's/x");
        expect(names('https://e.com/').sort()).toEqual(['%/ 1', '%F0%9F%90%B8/ 1', 'A/ 1', '_/ 1', 'a-b/ 1', 'a/ 2', "it's/ 1", 's?p=a/b 1', 's?p=a/c 1']);
        expect(names('https://e.com/a/')).toEqual(['/ 1', 'x 1']);
        expect(names('https://e.com/%/')).toEqual(['x 1']);
    });

    it('counts indexable pages, issues and warnings', () => {
        const put2 = (url: string, over: Partial<NewPage>) => store.pages.upsert(id, makeNewPage(url, over));
        put2('https://e.com/blog/a', { title: '', titleCount: 0, ttfbMs: 5000 });
        put2('https://e.com/blog/b', { statusCode: 404, fetchStatus: 'http-error', isIndexable: false });
        const [blog] = store.structure.children(id, 'https://e.com/', 50).entries;
        const types = (type: string) => [...store.issues.counts(id)].reduce((n, [issue, count]) => n + (ISSUE_BY_ID.get(issue)!.type === type ? count : 0), 0);
        expect(blog).toEqual({ url: 'https://e.com/blog/', name: 'blog/', isFolder: true, urls: 2, indexable: 1, issues: types('issue'), warnings: types('warning') });
        expect(blog!.issues).toBeGreaterThan(1);
        expect(blog!.warnings).toBeGreaterThan(0);
    });

    it('cuts long folders, and says how many entries there are', () => {
        put(...Array.from({ length: 30 }, (_, i) => `https://e.com/p${String(i).padStart(2, '0')}`), 'https://e.com/z/1');
        const { entries, total } = store.structure.children(id, 'https://e.com/', 10);
        expect([entries.length, total, entries[0]!.name, entries[9]!.name]).toEqual([10, 31, 'z/', 'p08']);
        expect(store.structure.children(id, 'https://nowhere.com/', 10)).toEqual({ entries: [], total: 0 });
    });

    it('agrees with the Pages view filtered to the folder, and keeps to its session', () => {
        const other = makeSession(store);
        store.pages.upsert(other, makeNewPage('https://e.com/a/1'));
        put('https://e.com/a', 'https://e.com/a/1', 'https://e.com/a/b/2', 'https://e.com/a0', 'https://e.com/a-/1', 'https://e.com/%/1', 'https://e.com/x/1');
        const walk = (folder: string | null): void => {
            for (const e of store.structure.children(id, folder, 50).entries) {
                if (!e.isFolder) continue;
                expect(store.pages.count(id, { folder: e.url }), e.url).toBe(e.urls);
                walk(e.url);
            }
        };
        walk(null);
        expect(store.pages.window(id, 0, 10, { folder: 'https://e.com/a/', sort: 'url', dir: 'asc' }).map((p) => p.url)).toEqual(['https://e.com/a/1', 'https://e.com/a/b/2']);
        expect(store.pages.count(id, { folder: 'https://e.com/a/', search: 'b' })).toBe(1);
    });
});
