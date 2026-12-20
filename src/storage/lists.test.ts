import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createListSession } from '../sessions/lifecycle.js';
import { formatSessionList } from '../sessions/format.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

const URLS = ['https://e.com/a', 'https://f.com/b', 'https://e.com/c'];

describe('list sessions', () => {
    let store: Store;

    beforeEach(() => {
        store = Store.open(tmpFile());
    });

    afterEach(() => {
        store.close();
    });

    it('stores the mode, source, first URL as start URL, and the list in order', () => {
        const s = createListSession(store, URLS, 'urls.txt', DEFAULT_CRAWL_OPTIONS);
        expect(s).toMatchObject({ mode: 'list', listSource: 'urls.txt', startUrl: 'https://e.com/a', status: 'running' });
        expect([...store.lists.iterate(s.id, 2)]).toEqual([['https://e.com/a', 'https://f.com/b'], ['https://e.com/c']]);
        expect(store.lists.count(s.id)).toBe(3);
    });

    it('refuses an empty list', () => {
        expect(() => createListSession(store, [], 'empty.txt', DEFAULT_CRAWL_OPTIONS)).toThrow(/no URLs/);
        expect(store.sessions.list()).toEqual([]);
    });

    it('keeps the list when the session is cleared for a restart, and drops it with the session', () => {
        const s = createListSession(store, URLS, 'urls.txt', DEFAULT_CRAWL_OPTIONS);
        store.pages.clearSession(s.id);
        expect(store.lists.count(s.id)).toBe(3);
        store.deleteSession(s.id);
        expect(store.lists.count(s.id)).toBe(0);
    });

    it('a spider session has mode spider and no list', () => {
        const s = store.sessions.create({ startUrl: 'https://e.com/', options: DEFAULT_CRAWL_OPTIONS, appVersion: 'x', crawleeVersion: 'y' });
        expect(s).toMatchObject({ mode: 'spider', listSource: null });
    });

    it('shows a list session by its source and size in --sessions', () => {
        const s = createListSession(store, URLS, 'urls.txt', DEFAULT_CRAWL_OPTIONS);
        const out = formatSessionList(store.sessions.list(), new Map(), new Map(), new Map([[s.id, 3]]));
        expect(out).toContain('list: urls.txt (3 URLs)');
        expect(out).not.toContain('https://e.com/a');
    });
});
