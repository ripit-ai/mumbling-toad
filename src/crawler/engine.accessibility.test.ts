import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { CrawlEngine } from './engine.js';
import type { RendererOptions, RenderResult } from './renderer.js';
import type { CrawlOptions } from './types.js';

let store: Store;
let site: FixtureSite;
afterEach(async () => {
    store.close();
    await site.close();
});

async function crawl(options: Partial<CrawlOptions>, rendered: Partial<RenderResult> = {}) {
    store = Store.open(':memory:');
    site = await startFixtureSite({ '/': { body: '<html lang="en"><title>T</title><a href="/x"></a></html>' } });
    const id = makeSession(store, `${site.url}/`, { requestDelayMs: 0, respectRobotsTxt: false, readSitemaps: false, maxPages: 1, ...options });
    const logs: string[] = [];
    const launched: RendererOptions[] = [];
    const engine = new CrawlEngine(store, id, {
        onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(),
        onLogMessage: (level, message) => logs.push(`${level} ${message}`),
    }, {
        rendererFactory: async (opts) => {
            launched.push(opts);
            return {
                crashes: 0, close: async () => {},
                render: async (input) => ({ html: input.body, clientRedirect: null, screenshot: null, screenshotError: null, accessibility: null, accessibilityError: null, ...rendered }),
            };
        },
    });
    await engine.start('new');
    return { page: store.pages.getByUrl(id, `${site.url}/`)!, issues: store.issues.idsForUrl(id, `${site.url}/`).filter((i) => i.startsWith('a11y-')), logs, launched };
}
const html = { engine: 'html', violations: [{ rule: 'link-name', count: 1, samples: ['<a href="/x"></a>'] }] };

describe('CrawlEngine accessibility checks', () => {
    it('stores what axe-core found in place of the HTML checks', async () => {
        const accessibility = { engine: 'axe' as const, violations: [{ rule: 'color-contrast', count: 3, samples: [] }] };
        const r = await crawl({ renderJs: true, accessibility: true }, { accessibility });
        expect(r.launched[0]!.accessibility).toBe(true);
        expect(r.page.accessibility).toEqual(accessibility);
        expect(r.issues).toEqual(['a11y-color-contrast']);
    });

    it('falls back to the HTML checks, with a warning, when axe-core failed', async () => {
        const r = await crawl({ renderJs: true, accessibility: true }, { accessibilityError: 'boom' });
        expect(r.page).toMatchObject({ fetchStatus: 'ok', accessibility: html });
        expect(r.logs).toContainEqual(`WARNING accessibility check failed for ${site.url}/ (HTML checks only): boom`);
    });

    it('checks the HTML without rendering, and says so when axe-core was asked for', async () => {
        const r = await crawl({ renderJs: false, accessibility: true });
        expect(r.launched).toEqual([]);
        expect(r.page.accessibility).toEqual(html);
        expect(r.issues).toEqual(['a11y-link-name']);
        expect(r.logs.filter((l) => l.includes('ccessibility'))).toEqual(['WARNING Accessibility checks with axe-core need JavaScript rendering: only the HTML checks run']);
        store.close();
        await site.close();
        expect((await crawl({ renderJs: false })).logs.filter((l) => l.includes('ccessibility'))).toEqual([]);
    });
});
