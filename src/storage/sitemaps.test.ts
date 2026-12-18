import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeSession } from '../test-support/pages.js';
import type { SitemapRecord } from './sitemaps.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

const E = 'https://e.com';

function sitemap(url: string, over: Partial<SitemapRecord> = {}): SitemapRecord {
    return {
        url, statusCode: 200, fetchStatus: 'non-html', errorMessage: null, urlCount: 2, sizeBytes: 300, isIndex: false,
        parentUrl: null, overLimit: false, fetchedAt: 1, ...over,
    };
}

describe('SitemapRepo', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    it('upsert replaces the record of a sitemap URL, keeping discovery order', () => {
        store.sitemaps.upsert(sid, sitemap(`${E}/index.xml`, { isIndex: true, urlCount: 0 }));
        store.sitemaps.upsert(sid, sitemap(`${E}/a.xml`, { parentUrl: `${E}/index.xml` }));
        store.sitemaps.upsert(sid, sitemap(`${E}/index.xml`, { isIndex: true, urlCount: 0, overLimit: true }));
        expect(store.sitemaps.list(sid)).toEqual([
            sitemap(`${E}/index.xml`, { isIndex: true, urlCount: 0, overLimit: true }),
            sitemap(`${E}/a.xml`, { parentUrl: `${E}/index.xml` }),
        ]);
        expect(store.sitemaps.count(sid)).toBe(2);
    });

    it('records which sitemaps list a URL, once each', () => {
        store.sitemaps.addUrls(sid, `${E}/a.xml`, [`${E}/p1`, `${E}/p2`]);
        store.sitemaps.addUrls(sid, `${E}/a.xml`, [`${E}/p1`]);
        store.sitemaps.addUrls(sid, `${E}/b.xml`, [`${E}/p1`]);
        expect(store.sitemaps.sitemapsOf(sid, `${E}/p1`)).toEqual([`${E}/a.xml`, `${E}/b.xml`]);
        expect(store.sitemaps.sitemapsOf(sid, `${E}/p2`)).toEqual([`${E}/a.xml`]);
        expect(store.sitemaps.sitemapsOf(sid, `${E}/unknown`)).toEqual([]);
        expect(store.sitemaps.countUrls(sid)).toBe(2);
    });

    it('clearSession and deleteSession remove sitemap rows, and clearSession resets sitemapsReadAt', () => {
        store.sitemaps.upsert(sid, sitemap(`${E}/a.xml`));
        store.sitemaps.addUrls(sid, `${E}/a.xml`, [`${E}/p1`]);
        store.sessions.update(sid, { sitemapsReadAt: 123 });
        expect(store.sessions.get(sid)!.sitemapsReadAt).toBe(123);
        store.pages.clearSession(sid);
        expect(store.sitemaps.count(sid)).toBe(0);
        expect(store.sitemaps.countUrls(sid)).toBe(0);
        expect(store.sessions.get(sid)!.sitemapsReadAt).toBeNull();

        store.sitemaps.addUrls(sid, `${E}/a.xml`, [`${E}/p1`]);
        store.deleteSession(sid);
        expect(store.db.prepare('SELECT COUNT(*) AS n FROM sitemap_urls').get()).toEqual({ n: 0 });
    });
});
