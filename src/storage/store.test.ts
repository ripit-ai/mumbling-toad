import { describe, expect, it } from 'vitest';
import type { CrawlOptions } from '../crawler/types.js';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { screenshotFile } from './paths.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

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

    it('deleteSession removes the session screenshot folder and leaves other sessions', () => {
        const db = tmpFile();
        const store = Store.open(db);
        const a = store.sessions.create(input).id;
        const b = store.sessions.create(input).id;
        for (const id of [a, b]) {
            const f = screenshotFile(db, id, 'https://e.com/');
            mkdirSync(dirname(f.absolute), { recursive: true });
            writeFileSync(f.absolute, 'png');
        }
        store.deleteSession(a);
        expect(existsSync(dirname(screenshotFile(db, a, 'https://e.com/').absolute))).toBe(false);
        expect(existsSync(screenshotFile(db, b, 'https://e.com/').absolute)).toBe(true);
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
