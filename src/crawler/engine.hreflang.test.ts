import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions } from './types.js';

const FAST: CrawlOptions = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, maxConcurrency: 2, respectRobotsTxt: false, readSitemaps: false };

describe('CrawlEngine hreflang', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;
    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
    });

    it('records hreflang edges and crawls internal alternates that nothing links to', async () => {
        site = await startFixtureSite({
            '/': { body: '<html><head><link rel="alternate" hreflang="en" href="/"><link rel="alternate" hreflang="fr" href="/fr/"><link rel="alternate" hreflang="de" href="https://other.example/de/"></head><body>home</body></html>' },
            '/fr/': { body: '<html><head><link rel="alternate" hreflang="fr" href="/fr/"></head><body>fr</body></html>' },
        });
        store = Store.open(tmpFile());
        const callbacks: EngineCallbacks = { onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(), onLogMessage: vi.fn() };
        const session = createSession(store, `${site.url}/`, FAST);
        await new CrawlEngine(store, session.id, callbacks).start('new');
        const edges = store.links.outlinks(session.id, `${site.url}/`, 0, 50).filter((l) => l.type === 'hreflang');
        expect(edges.map((l) => [l.anchor, l.toUrl, l.rel])).toEqual([
            ['en', `${site.url}/`, 'html'], ['fr', `${site.url}/fr/`, 'html'], ['de', 'https://other.example/de/', 'html'],
        ]);
        expect(store.pages.getByUrl(session.id, `${site.url}/fr/`)?.statusCode).toBe(200);
        expect(store.pages.getByUrl(session.id, 'https://other.example/de/')).toBeUndefined();
    }, 30_000);
});
