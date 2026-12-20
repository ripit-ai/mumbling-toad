import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { resolveCredentials } from '../credentials/resolve.js';
import { createSession } from '../sessions/lifecycle.js';
import { Store } from '../storage/store.js';
import { requireChromium } from '../test-support/chromium.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { CrawlEngine } from './engine.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const auth = { headers: { 'X-Secret': 's3' } };
const callbacks = { onPagesWritten: () => {}, onStatsUpdate: () => {}, onCrawlComplete: () => {}, onCrawlError: () => {} };

describe('CrawlEngine with credentials', () => {
    beforeAll(requireChromium, 30_000);
    let site: FixtureSite | undefined;
    let store: Store | undefined;
    afterEach(async () => {
        store?.close();
        await site?.close();
        site = undefined;
    });

    it('sends them with every kind of request, and says so first', async () => {
        site = await startFixtureSite({
            '/': { body: '<html><body><a href="/b">b</a><img src="/i.png"><script>fetch("/api")</script></body></html>' },
            '/b': {}, '/api': {},
            '/i.png': { body: PNG, headers: { 'content-type': 'image/png' } },
            '/robots.txt': { body: 'User-agent: *\nAllow: /', headers: { 'content-type': 'text/plain' } },
            '/sitemap.xml': { body: '<urlset><url><loc>/c</loc></url></urlset>', headers: { 'content-type': 'application/xml' } },
        });
        store = Store.open(':memory:');
        const { id } = createSession(store, `${site.url}/`, { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, renderJs: true, renderWaitMs: 1000, auth });
        const log: string[] = [];
        await new CrawlEngine(store, id, {
            ...callbacks, credentials: resolveCredentials(auth, `${site.url}/`),
            onLogMessage: (level, message) => log.push(`${level} ${message} @${site!.requests.length}`),
        }).start('new');
        const paths = site.requests.filter((r) => r.path !== '/favicon.ico');
        expect(new Set(paths.map((r) => r.path))).toEqual(new Set(['/', '/b', '/api', '/i.png', '/robots.txt', '/sitemap.xml', '/c']));
        for (const r of paths) expect([r.path, r.headers['x-secret']]).toEqual([r.path, 's3']);
        expect(log[0]).toMatch(/^INFO Credentials for .*X-Secret @0$/);
        expect(log[1]).toMatch(/^WARNING Secrets written directly.*header X-Secret.* @0$/);
    }, 30_000);

    it('refuses to crawl a session without the credentials it names', async () => {
        store = Store.open(':memory:');
        const { id } = createSession(store, 'https://e.test/', { ...DEFAULT_CRAWL_OPTIONS, auth });
        await expect(new CrawlEngine(store, id, callbacks).start('new')).rejects.toThrow('credentials');
    });
});
