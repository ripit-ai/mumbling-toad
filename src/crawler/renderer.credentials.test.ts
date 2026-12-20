import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolveCredentials } from '../credentials/resolve.js';
import type { AuthSpec } from '../credentials/spec.js';
import { requireChromium } from '../test-support/chromium.js';
import { startFixtureSite, testCert, type FixtureSite } from '../test-support/fixture-site.js';
import { Renderer, type RendererOptions } from './renderer.js';

const TIMEOUT = 30_000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!().catch(() => {});
});

async function site(...args: Parameters<typeof startFixtureSite>): Promise<FixtureSite> {
    const s = await startFixtureSite(...args);
    cleanups.push(() => s.close());
    return s;
}

async function render(url: string, body: string, auth: AuthSpec, opts: Partial<RendererOptions> = {}, startUrl = url) {
    const renderer = await Renderer.launch({
        userAgent: 'TestAgent/1.0', viewport: { preset: 'medium-desktop', width: 1366, height: 768 },
        blockAssets: false, renderWaitMs: 3000, screenshots: 'off', credentials: resolveCredentials(auth, startUrl), ...opts,
    });
    cleanups.push(() => renderer.close());
    return renderer.render({ url, status: 200, headers: { 'content-type': 'text/html' }, body: `<html><body>${body}</body></html>` });
}

/** A page that requests each URL in turn and writes what came back (cross-site ones blind). */
const calls = (...urls: string[]) => `<script>(async () => {
    for (const url of ${JSON.stringify(urls)}) {
        const r = await fetch(url, url.startsWith('http') ? { mode: 'no-cors' } : {}).catch((e) => ({ text: () => 'failed: ' + e.message }));
        document.body.append('[' + await r.text() + ']');
    }
})()</script>`;
const secrets = (s: FixtureSite) => s.requests.filter((r) => r.path !== '/favicon.ico').map((r) => [r.path, r.headers['x-secret']]);
const auth: AuthSpec = { headers: { 'X-Secret': 's3' } };

describe('Renderer with credentials', () => {
    beforeAll(requireChromium, TIMEOUT);

    it('adds them on every hop on the covered host, and on no other', async () => {
        const other = await site({ '/a.png': {}, '/direct': {}, '/json': {} }, '127.0.0.2');
        const own = await site({
            '/api': { body: 'api' },
            '/in': { status: 302, headers: { location: '/api' } },
            '/out': { status: 302, headers: { location: `${other.url}/json` } },
            '/out.png': { status: 302, headers: { location: `${other.url}/a.png` } },
        });
        const { html } = await render(`${own.url}/`, `<img src="/out.png">${calls('/api', '/in', `${own.url}/out`, `${other.url}/direct`)}`, auth);
        expect(html).toContain('[api][api]');
        expect(secrets(own).sort()).toEqual([['/api', 's3'], ['/api', 's3'], ['/in', 's3'], ['/out', 's3'], ['/out.png', 's3']]);
        expect(secrets(other).sort()).toEqual([['/a.png', undefined], ['/direct', undefined], ['/json', undefined]]);
    }, TIMEOUT);

    it('covers a host named in hosts', async () => {
        const api = await site({ '/json': {} }, '127.0.0.2');
        const own = await site({});
        await render(`${own.url}/`, calls(`${api.url}/json`), { ...auth, hosts: [api.url] });
        expect(secrets(api)).toEqual([['/json', 's3']]);
    }, TIMEOUT);

    it('sends its cookies beside the server\u2019s', async () => {
        const own = await site({ '/set': { headers: { 'set-cookie': 'sid=1; Path=/' } }, '/next': {} });
        await render(`${own.url}/`, calls('/set', '/next'), { headers: { Cookie: 'tok=T' } });
        expect(own.requests.filter((r) => r.path !== '/favicon.ico').map((r) => r.headers['cookie'])).toEqual(['tok=T', 'sid=1; tok=T']);
    }, TIMEOUT);

    it('presents the client certificate', async () => {
        const own = await site({ '/api': { body: 'locked api' } }, '127.0.0.1', { requireCert: true });
        const { html } = await render(`${own.url}/`, calls('/api'), {
            ...auth, clientCertificate: { pfx: testCert('client.p12'), passphrase: 'test-passphrase' },
        });
        expect(html).toContain('[locked api]');
        expect(secrets(own)).toEqual([['/api', 's3']]);
    }, TIMEOUT);

    it('gives nothing to a page on another host, whose scripts could use them against the covered one', async () => {
        const own = await site({ '/api': {} });
        const locked = await site({ '/api': {} }, '127.0.0.1', { requireCert: true });
        const other = await site({}, '127.0.0.2');
        await render(`${other.url}/`, calls(`${own.url}/api`), auth, {}, `${own.url}/`);
        expect(secrets(own)).toEqual([['/api', undefined]]);
        const cert = { clientCertificate: { pfx: testCert('client.p12'), passphrase: 'test-passphrase' } };
        await render(`${other.url}/`, calls(`${locked.url}/api`), cert, {}, `${locked.url}/`);
        expect(locked.requests).toEqual([]);
    }, TIMEOUT);

    it('tells the frames of a page apart', async () => {
        const frame = { headers: { 'content-type': 'text/html' } };
        const own = await site({ '/api': {}, '/frame': { ...frame, body: calls('/api?own') }, '/api?own': {}, '/api?neighbour': {}, '/api?blank': {} });
        // Another port is the same site, so Chromium runs this frame beside the page's own.
        const neighbour = await site({ '/': { ...frame, body: `${calls(`${own.url}/api?neighbour`)}
            <iframe srcdoc="<script>fetch('${own.url}/api?blank', { mode: 'no-cors' })</script>"></iframe>` } });
        await render(`${own.url}/`, `<iframe src="/frame"></iframe><iframe src="${neighbour.url}/"></iframe>`, auth);
        expect(secrets(own).sort()).toEqual([['/api?blank', undefined], ['/api?neighbour', undefined], ['/api?own', 's3'], ['/frame', 's3']]);
    }, TIMEOUT);

    it('keeps them from a foreign frame that moves itself to a data: or blob: page', async () => {
        const own = await site({ '/api?data': {}, '/api?blob': {} });
        const page = (path: string) => Buffer.from(`<script>fetch('${own.url}${path}', { mode: 'no-cors' })</script>`).toString('base64');
        const evil = await site({
            '/data': { body: `<script>location.href = 'data:text/html;base64,${page('/api?data')}'</script>` },
            '/blob': { body: `<script>location.href = URL.createObjectURL(new Blob([atob('${page('/api?blob')}')], { type: 'text/html' }))</script>` },
        });
        await render(`${own.url}/`, `<iframe src="${evil.url}/data"></iframe><iframe src="${evil.url}/blob"></iframe>`, auth);
        expect(secrets(own).sort()).toEqual([['/api?blob', undefined], ['/api?data', undefined]]);
    }, TIMEOUT);

    it('still blocks assets and reports script redirects', async () => {
        const own = await site({});
        const result = await render(`${own.url}/`, '<img src="/a.png"><script>setTimeout(() => { location.href = "/next" }, 50)</script>', auth, { blockAssets: true });
        expect(result.clientRedirect).toBe(`${own.url}/next`);
        expect(own.requests.map((r) => r.path)).not.toContain('/a.png');
        expect(own.requests.map((r) => r.path)).not.toContain('/next');
    }, TIMEOUT);
});
