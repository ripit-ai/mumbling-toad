import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import type { LinkInput } from './links.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

const E = 'https://e.com';

function link(toUrl: string, over: Partial<LinkInput> = {}): LinkInput {
    return { toUrl, type: 'hyperlink', anchor: '', rel: '', nofollow: false, isInternal: true, position: 0, ...over };
}

describe('LinkRepo', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    it('replaceFrom twice for one page leaves only the second set', () => {
        store.links.replaceFrom(sid, `${E}/`, [link(`${E}/a`, { position: 0 }), link(`${E}/b`, { position: 1 })]);
        store.links.replaceFrom(sid, `${E}/`, [link(`${E}/c`, { anchor: 'C', rel: 'nofollow', nofollow: true })]);
        const out = store.links.outlinks(sid, `${E}/`, 0, 10);
        expect(out).toEqual([
            {
                fromUrl: `${E}/`, toUrl: `${E}/c`, type: 'hyperlink', anchor: 'C', rel: 'nofollow', nofollow: true,
                isInternal: true, position: 0, fromStatus: null,
            },
        ]);
        expect(store.links.countOutlinks(sid, `${E}/`)).toBe(1);
        expect(store.links.countInlinks(sid, `${E}/a`)).toBe(0);
    });

    it('inlinks for a target returns rows from two sources', () => {
        store.links.replaceFrom(sid, `${E}/x`, [link(`${E}/t`, { anchor: 'from x' })]);
        store.links.replaceFrom(sid, `${E}/y`, [link(`${E}/t`, { anchor: 'from y', type: 'redirect' })]);
        store.links.replaceFrom(sid, `${E}/z`, [link(`${E}/other`)]);
        const ins = store.links.inlinks(sid, `${E}/t`, 0, 10);
        expect(ins.map((r) => [r.fromUrl, r.anchor, r.type])).toEqual([
            [`${E}/x`, 'from x', 'hyperlink'],
            [`${E}/y`, 'from y', 'redirect'],
        ]);
        expect(store.links.countInlinks(sid, `${E}/t`)).toBe(2);
    });

    it('pages with offset and limit', () => {
        const many = Array.from({ length: 7 }, (_, i) => link(`${E}/p${i}`, { position: i }));
        store.links.replaceFrom(sid, `${E}/`, many);
        expect(store.links.outlinks(sid, `${E}/`, 0, 3).map((r) => r.position)).toEqual([0, 1, 2]);
        expect(store.links.outlinks(sid, `${E}/`, 3, 3).map((r) => r.position)).toEqual([3, 4, 5]);
        expect(store.links.outlinks(sid, `${E}/`, 6, 3).map((r) => r.position)).toEqual([6]);
    });

    it('returns nothing for an unknown URL and keeps sessions apart', () => {
        const other = makeSession(store, `${E}/`);
        store.links.replaceFrom(sid, `${E}/`, [link(`${E}/a`)]);
        expect(store.links.outlinks(sid, `${E}/nope`, 0, 10)).toEqual([]);
        expect(store.links.countInlinks(sid, `${E}/nope`)).toBe(0);
        expect(store.links.outlinks(other, `${E}/`, 0, 10)).toEqual([]);
    });

    it('stores 5,000 links in one buffered op and pages through them (Review Focus 5)', () => {
        const exec = vi.spyOn(store.db, 'exec');
        const many = Array.from({ length: 5000 }, (_, i) => link(`${E}/p${i}`, { position: i }));
        store.buffer.enqueue(() => store.links.replaceFrom(sid, `${E}/`, many));
        store.buffer.flush();
        expect(exec.mock.calls.filter(([sql]) => sql === 'BEGIN IMMEDIATE')).toHaveLength(1);
        expect(store.links.countOutlinks(sid, `${E}/`)).toBe(5000);
        const window = store.links.outlinks(sid, `${E}/`, 0, 20);
        expect(window).toHaveLength(20);
        expect(store.links.outlinks(sid, `${E}/`, 4980, 20).map((r) => r.position)).toEqual(
            Array.from({ length: 20 }, (_, i) => 4980 + i),
        );
    });

    it('prepares the hot write-path statements once, not per call (I5)', () => {
        const page = (url: string) => makeNewPage(url);
        store.pages.upsertPage(sid, page(`${E}/warm`));
        store.pages.insertPageIfAbsent(sid, page(`${E}/warm2`));
        store.links.replaceFrom(sid, `${E}/warm`, [link(`${E}/w`)]);
        const prepare = vi.spyOn(store.db, 'prepare');
        store.urls.intern(sid, `${E}/new-url`);
        store.pages.upsertPage(sid, page(`${E}/x`));
        store.pages.insertPageIfAbsent(sid, page(`${E}/y`));
        store.links.replaceFrom(sid, `${E}/x`, [link(`${E}/a`), link(`${E}/b`)]);
        expect(prepare).not.toHaveBeenCalled();
    });

    it('replaceFrom outside a transaction is atomic on its own', () => {
        store.links.replaceFrom(sid, `${E}/`, [link(`${E}/a`)]);
        expect(store.db.isTransaction).toBe(false);
        expect(store.links.countOutlinks(sid, `${E}/`)).toBe(1);
    });

    it('inlinks carry the source page status, null when the source was not crawled', () => {
        store.pages.upsert(sid, makeNewPage(`${E}/x`));
        store.links.replaceFrom(sid, `${E}/x`, [link(`${E}/t`)]);
        store.links.replaceFrom(sid, `${E}/y`, [link(`${E}/t`)]);
        expect(store.links.inlinks(sid, `${E}/t`, 0, 10).map((r) => [r.fromUrl, r.fromStatus])).toEqual([
            [`${E}/x`, 200],
            [`${E}/y`, null],
        ]);
    });

    it('brokenLinks lists internal hyperlinks to 4xx/5xx targets, skipping external edges and 200 targets', () => {
        store.pages.upsert(sid, makeNewPage(`${E}/`));
        store.pages.upsert(sid, makeNewPage(`${E}/gone`, { statusCode: 404 }));
        store.pages.upsert(sid, makeNewPage(`${E}/ok`));
        store.pages.upsert(sid, makeNewPage('https://x.com/gone', { statusCode: 404 }));
        store.pages.upsert(sid, makeNewPage(`${E}/down`, { statusCode: 500 }));
        store.links.replaceFrom(sid, `${E}/`, [
            link(`${E}/gone`, { anchor: 'Gone', position: 0 }),
            link(`${E}/ok`, { position: 1 }),
            link('https://x.com/gone', { isInternal: false, position: 2 }),
            link(`${E}/gone`, { type: 'canonical', position: 3 }),
            link(`${E}/unknown`, { position: 4 }),
        ]);
        store.links.replaceFrom(sid, `${E}/ok`, [link(`${E}/down`, { anchor: 'Down' })]);
        expect([...store.links.brokenLinks(sid, 1)]).toEqual([
            { source: `${E}/`, target: `${E}/gone`, anchor: 'Gone', status: 404 },
            { source: `${E}/ok`, target: `${E}/down`, anchor: 'Down', status: 500 },
        ]);
    });
});
