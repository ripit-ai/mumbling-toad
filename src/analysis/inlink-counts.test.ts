import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LinkInput } from '../storage/links.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { inlinkCounts } from './inlink-counts.js';

const E = 'https://e.com';

function link(toUrl: string, over: Partial<LinkInput> = {}): LinkInput {
    return { toUrl, type: 'hyperlink', anchor: '', rel: '', nofollow: false, isInternal: true, position: 0, ...over };
}

describe('inlink counts analysis', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    it('counts hyperlinks and unique sources, sets 0 for pages without inlinks, ignores canonicals', async () => {
        for (const p of ['/', '/a', '/b', '/c']) store.pages.upsert(sid, makeNewPage(`${E}${p}`));
        store.links.replaceFrom(sid, `${E}/`, [link(`${E}/a`, { position: 0 }), link(`${E}/a`, { position: 1 })]);
        store.links.replaceFrom(sid, `${E}/b`, [link(`${E}/a`)]);
        store.links.replaceFrom(sid, `${E}/c`, [link(`${E}/c`, { type: 'canonical' }), link(`${E}/b`, { type: 'redirect' })]);
        const other = makeSession(store, `${E}/`);
        store.pages.upsert(other, makeNewPage(`${E}/a`));
        store.links.replaceFrom(other, `${E}/x`, [link(`${E}/a`)]);

        const pct: number[] = [];
        await inlinkCounts.run({ store, sessionId: sid, progress: (p) => pct.push(p) });

        const get = (p: string) => store.pages.getByUrl(sid, `${E}${p}`)!;
        expect(get('/a')).toMatchObject({ inlinksCount: 3, uniqueInlinksCount: 2 });
        expect(get('/')).toMatchObject({ inlinksCount: 0, uniqueInlinksCount: 0 });
        expect(get('/c')).toMatchObject({ inlinksCount: 0, uniqueInlinksCount: 0 });
        expect(get('/b')).toMatchObject({ inlinksCount: 0, uniqueInlinksCount: 0 });
        // Other sessions are untouched.
        expect(store.pages.getByUrl(other, `${E}/a`)).toMatchObject({ inlinksCount: null });
        expect(pct.at(-1)).toBe(100);
    });
});
