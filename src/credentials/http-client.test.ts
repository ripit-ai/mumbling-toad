import { ImpitHttpClient } from '@crawlee/impit-client';
import { Session } from 'crawlee';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCapped, fetchMetrics, ManualRedirectHttpClient } from '../crawler/http-client.js';
import { startFixtureSite, testCert, type FixtureSite } from '../test-support/fixture-site.js';
import { CredentialHttpClient } from './http-client.js';
import { resolveCredentials } from './resolve.js';

const sites: FixtureSite[] = [];
const start = async (...args: Parameters<typeof startFixtureSite>) => {
    const site = await startFixtureSite(...args);
    sites.push(site);
    return site;
};
afterEach(async () => {
    await Promise.all(sites.splice(0).map((s) => s.close()));
});
const client = (url: string, headers: Record<string, string> = { 'X-Secret': 's3' }) =>
    new CredentialHttpClient(resolveCredentials({ headers }, url));
const capped = (c: CredentialHttpClient, url: string) => fetchCapped(c, url, { allow: () => true, userAgent: 'bot', maxBytes: 1e6, timeoutMs: 5000 });

describe('CredentialHttpClient', () => {
    it('gives page requests the headers, only on the covered host', async () => {
        const own = await start({ '/': {} });
        const other = await start({ '/': {} }, '127.0.0.2');
        const pages = new ManualRedirectHttpClient(client(own.url), { userAgent: 'bot' });
        const response = await pages.sendRequest(new Request(`${own.url}/`));
        await pages.sendRequest(new Request(`${other.url}/`));
        expect(own.requests).toHaveLength(1);
        expect(own.requests[0]!.headers).toMatchObject({ 'x-secret': 's3', 'user-agent': 'bot' });
        expect(other.requests[0]!.headers).not.toHaveProperty('x-secret');
        expect(fetchMetrics(response)).not.toBeNull();
    });

    it('decides again on every redirect hop, for sitemaps and robots.txt', async () => {
        const other = await start({ '/s.xml': { body: 'other' }, '/robots.txt': { body: 'User-agent: *', headers: { 'content-type': 'text/plain' } } }, '127.0.0.2');
        const own = await start({
            '/s.xml': { status: 302, headers: { location: '/s2.xml' } },
            '/s2.xml': { status: 302, headers: { location: `${other.url}/s.xml` } },
            '/robots.txt': { status: 302, headers: { location: `${other.url}/robots.txt` } },
        });
        const c = client(own.url);
        expect((await capped(c, `${own.url}/s.xml`)).body).toBe('other');
        const robots = new ManualRedirectHttpClient(c, { allowRedirect: () => true });
        // Crawlee asks for robots.txt with redirects followed.
        await robots.sendRequest(new Request(`${own.url}/robots.txt`));
        expect(own.requests.map((r) => r.headers['x-secret'])).toEqual(['s3', 's3', 's3']);
        expect(other.requests.map((r) => r.path)).toEqual(['/s.xml', '/robots.txt']);
        for (const r of other.requests) expect(r.headers).not.toHaveProperty('x-secret');
    });

    it('sends its cookies beside the server\u2019s, which win when they share a name', async () => {
        const own = await start({ '/': { headers: { 'set-cookie': 'sid=1; Path=/' } }, '/b': { headers: { 'set-cookie': 'tok=new; Path=/' } }, '/c': {} });
        const c = client(own.url, { Cookie: 'tok=T; a=b' });
        const session = new Session();
        for (const path of ['/', '/b', '/c']) await c.sendRequest(new Request(own.url + path), { session });
        expect(own.requests.map((r) => r.headers['cookie'])).toEqual(['tok=T; a=b', 'sid=1; tok=T; a=b', 'sid=1; tok=new; a=b']);
    });

    it('still warms impit up before timing', () => {
        expect(client('https://e.com')).toBeInstanceOf(ImpitHttpClient);
    });

    it('presents the client certificate on the covered host, and uses impit elsewhere', async () => {
        const own = await start({ '/': { body: 'in' } }, '127.0.0.1', { requireCert: true });
        const other = await start({ '/': { body: 'other' } }, '127.0.0.2', {});
        const c = new CredentialHttpClient(resolveCredentials({
            headers: { 'X-Secret': 's3' }, clientCertificate: { cert: testCert('client.pem'), key: testCert('client.key') },
        }, own.url));
        const impit = vi.spyOn(ImpitHttpClient.prototype as unknown as { fetch: () => Promise<Response> }, 'fetch');
        try {
            expect((await capped(c, `${own.url}/`)).body).toBe('in');
            expect(impit).not.toHaveBeenCalled();
            expect(own.requests[0]!.headers['x-secret']).toBe('s3');
            await c.sendRequest(new Request(`${other.url}/`), { ignoreTlsErrors: true });
            expect(impit).toHaveBeenCalledOnce();
        } finally {
            impit.mockRestore();
        }
    });
});
