import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpDir } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { makeSession } from '../test-support/pages.js';
import { SpellingChecker } from '../spelling/checker.js';
import { CrawlEngine } from './engine.js';
import type { CrawlOptions } from './types.js';

let store: Store;
let site: FixtureSite;
afterEach(async () => {
    store.close();
    await site.close();
});

async function crawl(options: Partial<CrawlOptions>) {
    store = Store.open(':memory:');
    const html = (lang: string, body: string) => ({ body: `<html lang="${lang}"><title>Our shop</title><body>${body}</body></html>` });
    site = await startFixtureSite({
        '/': html('en', '<p>We recieve frobs. <a href="/fr">a</a> <a href="/fr2">b</a> <a href="/gone">c</a></p>'),
        '/fr': html('fr', '<p>bonjour</p>'), '/fr2': html('fr', '<p>bonsoir</p>'),
        '/gone': { ...html('en', '<p>not foundd</p>'), status: 404 },
    });
    const id = makeSession(store, `${site.url}/`, { requestDelayMs: 0, respectRobotsTxt: false, readSitemaps: false, ...options });
    const logs: string[] = [];
    await new CrawlEngine(store, id, {
        onPagesWritten: vi.fn(), onStatsUpdate: vi.fn(), onCrawlComplete: vi.fn(), onCrawlError: vi.fn(),
        onLogMessage: (level, message) => logs.push(`${level} ${message}`),
    }, { dictionaryFolder: tmpDir() }).start('new');
    const at = (path: string) => store.pages.getByUrl(id, `${site.url}${path}`)!;
    return { at, logs: logs.filter((l) => l.includes('Spelling')), issues: (path: string) => store.issues.idsForUrl(id, `${site.url}${path}`) };
}

describe('CrawlEngine spelling', () => {
    it('checks the pages that load, with the ignore list, and warns once about a missing dictionary', async () => {
        const r = await crawl({ spelling: true, spellingIgnore: ['Frobs'] });
        expect(r.at('/').spelling).toEqual({ language: 'en', total: 1, words: [{ word: 'recieve', count: 1, suggestion: 'receive' }] });
        expect(r.issues('/')).toContain('content-spelling');
        expect(r.at('/fr').spelling).toMatchObject({ language: 'fr', skipped: 'no-dictionary' });
        expect(r.issues('/fr')).not.toContain('content-spelling');
        expect(r.at('/gone').spelling).toBeNull();
        expect(r.logs).toHaveLength(1);
        expect(r.logs[0]).toMatch(/^WARNING Spelling: no fr dictionary/);
    });

    it('keeps the pages when the check itself fails, and says so once', async () => {
        vi.spyOn(SpellingChecker.prototype, 'check').mockImplementation(() => { throw new Error('boom'); });
        const r = await crawl({ spelling: true });
        vi.restoreAllMocks();
        expect(r.at('/')).toMatchObject({ fetchStatus: 'ok', spelling: null });
        expect(r.at('/fr')).toMatchObject({ fetchStatus: 'ok', spelling: null });
        expect(r.logs).toEqual(['WARNING Spelling: the check failed and is off for the rest of this crawl: boom']);
    });

    it('does nothing by default', async () => {
        const r = await crawl({});
        expect(r.at('/').spelling).toBeNull();
        expect(r.logs).toEqual([]);
    });
});
