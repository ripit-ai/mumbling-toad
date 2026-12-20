import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { CrawlEngine, type EngineCallbacks } from './engine.js';
import type { CrawlOptions } from './types.js';

const FAST: CrawlOptions = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, maxConcurrency: 1, respectRobotsTxt: false, readSitemaps: false };
const PRODUCT = `<html><head><title>t</title><meta property="og:image" content="/img.png">
<script>dataLayer.push({"sku":"AB-1"}); window.gtm = "googletagmanager.com/gtm.js";</script></head>
<body><h1>Widget</h1><span class="price"> $9.99 </span><span class="price">$12</span>
<a href="/a">a</a><a href="/b">b</a></body></html>`;

describe('CrawlEngine custom search and extraction', () => {
    let site: FixtureSite | undefined;
    let store: Store | undefined;

    afterEach(async () => {
        store?.close();
        store = undefined;
        await site?.close();
    });

    async function crawl(routes: Record<string, FixtureRoute>, options: Partial<CrawlOptions>) {
        site = await startFixtureSite(routes);
        store = Store.open(tmpFile());
        const logs: string[] = [];
        const callbacks: EngineCallbacks = {
            onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(),
            onLogMessage: (level, message) => logs.push(`${level} ${message}`),
        };
        const session = createSession(store, `${site.url}/`, { ...FAST, maxDepth: 0, ...options });
        await new CrawlEngine(store, session.id, callbacks).start('new');
        return { page: store.pages.getByUrl(session.id, `${site.url}/`)!, logs };
    }

    it('stores search counts and extraction values', async () => {
        const { page } = await crawl({ '/': { body: PRODUCT } }, {
            customSearch: ['GTM: contains googletagmanager.com/gtm.js', 'No GA: !contains /gtag\\(/', 'Price word: contains /\\$\\d+/'],
            customExtraction: [
                'Price: text .price', 'Image: attr meta[property="og:image"] @content', 'Links: count a[href]',
                'SKU: regex /"sku":"([^"]+)"/', 'Heading: html h1', 'Missing: text .nothing',
            ],
        });
        expect(page.custom).toEqual({
            GTM: 1, 'No GA': 0, 'Price word': 2,
            Price: '$9.99 | $12', Image: '/img.png', Links: '2', SKU: 'AB-1', Heading: 'Widget', Missing: '',
        });
    }, 20_000);

    it('joins at most 10 matches and caps the value at 1,000 characters', async () => {
        const items = Array.from({ length: 15 }, (_, i) => `<li>${i}${'x'.repeat(150)}</li>`).join('');
        const { page } = await crawl({ '/': { body: `<html><body><ul>${items}</ul></body></html>` } }, {
            customExtraction: ['Items: text li'],
        });
        const value = page.custom!['Items'] as string;
        expect(value.length).toBeLessThanOrEqual(1000);
        expect(value.split(' | ').length).toBeLessThanOrEqual(10);
        expect(value.startsWith(`0${'x'.repeat(150)} | 1`)).toBe(true);
    }, 20_000);

    it('stores no custom values when the session has no rules', async () => {
        const { page } = await crawl({ '/': { body: PRODUCT } }, {});
        expect(page.custom).toBeNull();
    }, 20_000);
});
