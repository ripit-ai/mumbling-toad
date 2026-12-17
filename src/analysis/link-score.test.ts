import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LinkInput } from '../storage/links.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { linkScore } from './link-score.js';

const E = 'https://e.com';
const u = (p: string) => `${E}${p}`;

function link(toUrl: string, over: Partial<LinkInput> = {}): LinkInput {
    return { toUrl, type: 'hyperlink', anchor: '', rel: '', nofollow: false, isInternal: true, position: 0, ...over };
}

describe('link score analysis', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    const page = (path: string, session = sid) => store.pages.upsert(session, makeNewPage(u(path)));
    const scoreOf = (path: string, session = sid) => store.pages.getByUrl(session, u(path))!.linkScore;
    const run = async () => {
        const pct: number[] = [];
        await linkScore.run({ store, sessionId: sid, progress: (p) => pct.push(p) });
        return pct;
    };

    it('has the link-score id and label', () => {
        expect(linkScore).toMatchObject({ id: 'link-score', label: 'Link score' });
    });

    it('scores the most-linked page 100 and orders the rest by rank', async () => {
        for (const p of ['/', '/a', '/b']) page(p);
        store.links.replaceFrom(sid, u('/'), [link(u('/a'), { position: 0 }), link(u('/b'), { position: 1 })]);
        store.links.replaceFrom(sid, u('/a'), [link(u('/b'))]);
        store.links.replaceFrom(sid, u('/b'), [link(u('/'))]);
        const pct = await run();
        const [root, a, b] = [scoreOf('/')!, scoreOf('/a')!, scoreOf('/b')!];
        expect(b).toBe(100);
        expect(a).toBeLessThanOrEqual(root);
        expect(root).toBeLessThanOrEqual(b);
        for (const s of [root, a, b]) {
            expect(Number.isInteger(s)).toBe(true);
            expect(s).toBeGreaterThanOrEqual(0);
            expect(s).toBeLessThanOrEqual(100);
        }
        expect(pct.at(-1)).toBe(100);
    });

    it('ignores nofollow and external edges', async () => {
        for (const p of ['/', '/x', '/y']) page(p);
        store.links.replaceFrom(sid, u('/'), [
            link(u('/x'), { nofollow: true, position: 0 }),
            link('https://other.com/', { isInternal: false, position: 1 }),
        ]);
        await run();
        expect(scoreOf('/x')).not.toBeNull();
        expect(scoreOf('/x')).toBe(scoreOf('/y'));
    });

    it('leaves other sessions untouched', async () => {
        page('/');
        const other = makeSession(store, `${E}/`);
        page('/', other);
        page('/a', other);
        store.links.replaceFrom(other, u('/'), [link(u('/a'))]);
        await run();
        expect(scoreOf('/')).toBe(100);
        expect(scoreOf('/', other)).toBeNull();
        expect(scoreOf('/a', other)).toBeNull();
    });

    it('writes nothing for an empty session', async () => {
        await expect(run()).resolves.toBeDefined();
    });
});
