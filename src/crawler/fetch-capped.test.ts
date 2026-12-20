import { gzipSync } from 'node:zlib';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { afterEach, describe, expect, it } from 'vitest';
import { startDeadHost } from '../test-support/dead-host.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { fetchCapped } from './http-client.js';

const XML = '<?xml version="1.0"?><urlset><url><loc>https://e.com/a</loc></url></urlset>';
const xml = (body: string | Buffer, headers: Record<string, string> = {}): FixtureRoute => ({
    headers: { 'content-type': 'application/xml', ...headers },
    body,
});

describe('fetchCapped', () => {
    const sites: FixtureSite[] = [];
    const client = new ImpitHttpClient();
    afterEach(async () => {
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });
    const site = async (routes: Record<string, FixtureRoute>) => {
        const s = await startFixtureSite(routes);
        sites.push(s);
        return s;
    };
    const opts = (over: Partial<Parameters<typeof fetchCapped>[2]> = {}) => ({
        allow: () => true, maxBytes: 1_000, timeoutMs: 5_000, ...over,
    });

    it('returns the body, status and content type', async () => {
        const s = await site({ '/sitemap.xml': xml(XML) });
        expect(await fetchCapped(client, `${s.url}/sitemap.xml`, opts())).toEqual({
            finalUrl: `${s.url}/sitemap.xml`, status: 200, contentType: 'application/xml', body: XML,
            sizeBytes: XML.length, overLimit: false, error: null,
        });
    });

    it('sends the user-agent', async () => {
        const s = await site({ '/sitemap.xml': xml(XML) });
        await fetchCapped(client, `${s.url}/sitemap.xml`, opts({ userAgent: 'ToadBot/1' }));
        expect(s.requests[0]!.headers['user-agent']).toBe('ToadBot/1');
    });

    it('follows redirects the scope allows, and refuses one it does not', async () => {
        const s = await site({
            '/old.xml': { status: 301, headers: { location: '/sitemap.xml' } },
            '/away.xml': { status: 302, headers: { location: 'https://elsewhere.invalid/x.xml' } },
            '/sitemap.xml': xml(XML),
        });
        const followed = await fetchCapped(client, `${s.url}/old.xml`, opts());
        expect(followed).toMatchObject({ finalUrl: `${s.url}/sitemap.xml`, status: 200, body: XML, error: null });
        const refused = await fetchCapped(client, `${s.url}/away.xml`, opts({ allow: (u) => u.startsWith(s.url) }));
        expect(refused).toMatchObject({ status: 302, body: '', error: 'redirect out of scope: https://elsewhere.invalid/x.xml' });
    });

    it('stops reading past maxBytes and flags it', async () => {
        const s = await site({ '/big.xml': xml('x'.repeat(5_000)) });
        const r = await fetchCapped(client, `${s.url}/big.xml`, opts({ maxBytes: 1_000 }));
        expect(r).toMatchObject({ overLimit: true, sizeBytes: 1_000, error: null });
        expect(r.body).toHaveLength(1_000);
    });

    it('decompresses a gzipped sitemap, and caps a gzip bomb', async () => {
        const s = await site({
            '/sitemap.xml.gz': xml(gzipSync(XML), { 'content-type': 'application/x-gzip' }),
            '/bomb.xml.gz': xml(gzipSync(Buffer.alloc(4_000, 'a')), { 'content-type': 'application/x-gzip' }),
        });
        expect(await fetchCapped(client, `${s.url}/sitemap.xml.gz`, opts())).toMatchObject({ body: XML, overLimit: false, sizeBytes: XML.length });
        const bomb = await fetchCapped(client, `${s.url}/bomb.xml.gz`, opts({ maxBytes: 1_000 }));
        expect(bomb).toMatchObject({ overLimit: true, sizeBytes: 1_000 });
        expect(bomb.body).toHaveLength(1_000);
    });

    it('gives up on a body that never ends after timeoutMs', async () => {
        const s = await site({ '/sitemap.xml': { ...xml('<urlset>'), neverEnd: true } });
        const started = Date.now();
        const r = await fetchCapped(client, `${s.url}/sitemap.xml`, opts({ timeoutMs: 500 }));
        expect(Date.now() - started).toBeLessThan(3_000);
        expect(r.status).toBeNull();
        expect(r.error).not.toBeNull();
    });

    it('stops when its signal aborts', async () => {
        const s = await site({ '/sitemap.xml': { ...xml('<urlset>'), neverEnd: true } });
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 200);
        const started = Date.now();
        const r = await fetchCapped(client, `${s.url}/sitemap.xml`, opts({ timeoutMs: 30_000, signal: stop.signal }));
        expect(Date.now() - started).toBeLessThan(3_000);
        expect(r.error).not.toBeNull();
    });

    it('reports a request that fails as an error with no status', async () => {
        const dead = await startDeadHost();
        const r = await fetchCapped(client, `${dead.url}/sitemap.xml`, opts()).finally(dead.close);
        expect(r.status).toBeNull();
        expect(r.error).toEqual(expect.any(String));
        expect(r.body).toBe('');
    });
});
