import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { NO_AUDIT_FIELDS, type CrawlOptions, type NewPage, type PageData } from '../crawler/types.js';
import type { Store } from '../storage/store.js';

/** A complete NewPage with harmless defaults, for tests. */
export function makeNewPage(url: string, over: Partial<NewPage> = {}): NewPage {
    return {
        url,
        finalUrl: url,
        statusCode: 200,
        fetchStatus: 'ok',
        errorMessage: null,
        contentType: 'text/html',
        responseTimeMs: 10,
        ttfbMs: null,
        htmlBytes: null,
        crawlDepth: 1,
        title: 't',
        metaDescription: '',
        h1: '',
        wordCount: 1,
        canonical: '',
        metaRobots: '',
        xRobotsTag: '',
        isIndexable: true,
        indexabilityReasons: [],
        redirectUrl: null,
        redirectType: null,
        outlinksCount: null,
        crawledAt: 0,
        screenshotPath: null,
        custom: null,
        ...NO_AUDIT_FIELDS,
        ...over,
    };
}

/** A complete PageData (as read from the store), for tests. */
export function makePage(url: string, over: Partial<PageData> = {}): PageData {
    return { ...makeNewPage(url), seq: 1, inlinksCount: null, uniqueInlinksCount: null, linkScore: null, inSitemap: 0, ...over };
}

/** Create a session in the store and return its id. */
export function makeSession(store: Store, startUrl = 'https://e.com/', options: Partial<CrawlOptions> = {}): number {
    return store.sessions.create({
        startUrl,
        options: { ...DEFAULT_CRAWL_OPTIONS, ...options },
        appVersion: 'test',
        crawleeVersion: 'test',
    }).id;
}

/** Insert `count` pages `${base}/p${i}` in one transaction. */
export function seedPages(store: Store, sessionId: number, count: number, base = 'https://e.com'): void {
    store.db.exec('BEGIN');
    try {
        for (let i = 0; i < count; i++) store.pages.upsert(sessionId, makeNewPage(`${base}/p${i}`));
        store.db.exec('COMMIT');
    } catch (e) {
        store.db.exec('ROLLBACK');
        throw e;
    }
}
