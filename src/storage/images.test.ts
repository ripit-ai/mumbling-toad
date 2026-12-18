import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeSession } from '../test-support/pages.js';
import type { ImageInput, ImageResource } from './images.js';
import { Store } from './store.js';
import { tmpFile } from './test-helpers.js';

const E = 'https://e.com';

function img(url: string, over: Partial<ImageInput> = {}): ImageInput {
    return { url, alt: 'a picture', hasWidth: true, hasHeight: true, position: 0, ...over };
}

function resource(url: string, over: Partial<ImageResource> = {}): ImageResource {
    return {
        url, statusCode: 200, fetchStatus: 'non-html', errorMessage: null, contentType: 'image/png', sizeBytes: 1234,
        responseTimeMs: 5, redirectUrl: null, crawledAt: 1, ...over,
    };
}

describe('ImageRepo', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        store.close();
    });

    it('replaceForPage keeps only the latest images of a page', () => {
        store.images.replaceForPage(sid, `${E}/`, [img(`${E}/a.png`), img(`${E}/b.png`, { position: 1 })]);
        store.images.replaceForPage(sid, `${E}/`, [img(`${E}/c.png`, { alt: null, hasWidth: false })]);
        expect(store.images.forPage(sid, `${E}/`)).toEqual([
            { url: `${E}/c.png`, alt: null, hasWidth: false, hasHeight: true, position: 0 },
        ]);
        // Images no page uses any more (and never fetched) leave the list.
        expect(store.images.window(sid, 0, 10).map((r) => r.url)).toEqual([`${E}/c.png`]);
    });

    it('lists each image once, in discovery order, with its uses and the fetched response', () => {
        store.images.replaceForPage(sid, `${E}/`, [
            img(`${E}/logo.png`),
            img(`${E}/hero.jpg`, { alt: null, position: 1 }),
            // The same image twice on one page counts that page once, but both uses for alt.
            img(`${E}/hero.jpg`, { alt: '  ', position: 2 }),
        ]);
        store.images.replaceForPage(sid, `${E}/about`, [img(`${E}/logo.png`, { alt: '' })]);
        store.images.upsertResource(sid, resource(`${E}/logo.png`, { sizeBytes: 2048 }));

        expect(store.images.count(sid)).toBe(2);
        expect(store.images.window(sid, 0, 10)).toEqual([
            {
                url: `${E}/logo.png`, statusCode: 200, fetchStatus: 'non-html', contentType: 'image/png', sizeBytes: 2048,
                redirectUrl: null, pages: 2, noAlt: 1, alt: 'a picture',
            },
            {
                url: `${E}/hero.jpg`, statusCode: null, fetchStatus: null, contentType: '', sizeBytes: null,
                redirectUrl: null, pages: 1, noAlt: 2, alt: null,
            },
        ]);
        expect(store.images.window(sid, 1, 10).map((r) => r.url)).toEqual([`${E}/hero.jpg`]);
    });

    it('lists a fetched image no page shows with <img> (a linked image), with no uses', () => {
        store.images.upsertResource(sid, resource(`${E}/linked.gif`, { contentType: 'image/gif', sizeBytes: null }));
        expect(store.images.window(sid, 0, 10)).toEqual([
            {
                url: `${E}/linked.gif`, statusCode: 200, fetchStatus: 'non-html', contentType: 'image/gif', sizeBytes: null,
                redirectUrl: null, pages: 0, noAlt: 0, alt: null,
            },
        ]);
    });

    it('upsertResource replaces an earlier response for the same URL and reports whether it inserted', () => {
        expect(store.images.upsertResource(sid, resource(`${E}/a.png`, { statusCode: 500, fetchStatus: 'http-error' }))).toBe(true);
        expect(store.images.upsertResource(sid, resource(`${E}/a.png`, { redirectUrl: `${E}/b.png`, statusCode: 301, fetchStatus: 'redirect' }))).toBe(false);
        expect(store.images.window(sid, 0, 10)[0]).toMatchObject({ statusCode: 301, fetchStatus: 'redirect', redirectUrl: `${E}/b.png` });
        expect(store.images.countFetched(sid)).toBe(1);
    });

    it('iterates every image in discovery order, in batches', () => {
        const urls = Array.from({ length: 7 }, (_, i) => `${E}/i${i}.png`);
        store.images.replaceForPage(sid, `${E}/`, urls.map((u, i) => img(u, { position: i })));
        expect([...store.images.iterate(sid, 3)].map((r) => r.url)).toEqual(urls);
    });

    it('keeps each session separate, and clearSession and deleteSession remove a session\u2019s images', () => {
        const other = makeSession(store, `${E}/`);
        store.images.replaceForPage(sid, `${E}/`, [img(`${E}/a.png`)]);
        store.images.upsertResource(sid, resource(`${E}/a.png`));
        store.images.replaceForPage(other, `${E}/`, [img(`${E}/b.png`)]);
        expect(store.images.window(other, 0, 10).map((r) => r.url)).toEqual([`${E}/b.png`]);

        store.pages.clearSession(sid);
        expect(store.images.count(sid)).toBe(0);
        expect(store.images.countFetched(sid)).toBe(0);
        store.deleteSession(other);
        expect(store.db.prepare('SELECT COUNT(*) AS n FROM page_images').get()).toEqual({ n: 0 });
    });
});
