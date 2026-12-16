import { describe, expect, it } from 'vitest';
import type { CrawlOptions } from '../crawler/types.js';
import { Store } from './store.js';

const input = { startUrl: 'https://e.com', options: {} as CrawlOptions, appVersion: '1', crawleeVersion: '1' };

describe('Store', () => {
    it('does not keep url ids from a rolled-back buffer batch', () => {
        const store = Store.open(':memory:');
        const sid = store.sessions.create(input).id;
        store.buffer.enqueue(() => {
            store.urls.intern(sid, 'https://e.com/a');
            throw new Error('boom');
        });
        expect(() => store.buffer.flush()).toThrow('boom');
        expect(store.urls.idOf(sid, 'https://e.com/a')).toBeUndefined();
        store.close();
    });

    it('deleteSession clears the url cache', () => {
        const store = Store.open(':memory:');
        const sid = store.sessions.create(input).id;
        store.urls.intern(sid, 'https://e.com/a');
        store.deleteSession(sid);
        expect(store.urls.idOf(sid, 'https://e.com/a')).toBeUndefined();
        store.close();
    });
});
