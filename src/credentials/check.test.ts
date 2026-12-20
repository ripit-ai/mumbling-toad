import { afterEach, describe, expect, it } from 'vitest';
import { startDeadHost } from '../test-support/dead-host.js';
import { startFixtureSite, testCert, type FixtureSite } from '../test-support/fixture-site.js';
import { checkAccess } from './check.js';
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
const check = (url: string, auth: Parameters<typeof resolveCredentials>[0] = { headers: { 'X-Secret': 'hunter2' } }) =>
    checkAccess(resolveCredentials(auth, url), url, { userAgent: 'bot', timeoutMs: 5000 });

describe('checkAccess', () => {
    it.each([200, 404, 500])('is content with a %i: the crawl records it', async (status) => {
        const site = await start({ '/': { status } });
        expect(await check(`${site.url}/`)).toBeNull();
        expect(site.requests).toHaveLength(1);
        expect(site.requests[0]!.headers).toMatchObject({ 'x-secret': 'hunter2', 'user-agent': 'bot' });
    });

    it.each([401, 403])('reports a %i, also after a redirect on the site', async (status) => {
        const site = await start({ '/': { status: 302, headers: { location: '/in' } }, '/in': { status } });
        const message = await check(`${site.url}/`);
        expect(message).toBe(`127.0.0.1 answered ${status}: check the credentials`);
    });

    it('follows redirects on the site to their end, and leaves other sites to the crawl', async () => {
        const other = await start({ '/': { status: 403 } }, '127.0.0.2');
        const site = await start({ '/': { status: 302, headers: { location: '/in' } }, '/in': {}, '/out': { status: 302, headers: { location: other.url } } });
        expect(await check(`${site.url}/`)).toBeNull();
        expect(site.requests).toHaveLength(2);
        expect(await check(`${site.url}/out`)).toBeNull();
        expect(other.requests).toHaveLength(0);
    });

    it('recognises Cloudflare Access turning the token away', async () => {
        const site = await start({ '/': { status: 302, headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/x?kid=1' } } });
        const message = await check(`${site.url}/`);
        expect(message).toContain('Cloudflare Access');
        expect(message).toContain('service token');
        expect(message).toContain('Service Auth');
    });

    it.each(['TLSv1.2', 'TLSv1.3'] as const)('names the client certificate when the server rejects it (%s)', async (maxVersion) => {
        const site = await start({ '/': {} }, '127.0.0.1', { requireCert: true, maxVersion });
        const good = { clientCertificate: { pfx: testCert('client.p12'), passphrase: 'test-passphrase' } };
        expect(await check(`${site.url}/`, good)).toBeNull();
        // Self-signed by nobody the server knows.
        const bad = { clientCertificate: { cert: testCert('stranger.pem'), key: testCert('stranger.key') } };
        expect(await check(`${site.url}/`, bad)).toContain('client certificate');
    });

    it('leaves an unreachable server to the crawl', async () => {
        const dead = await startDeadHost();
        try {
            expect(await check(`${dead.url}/`)).toBeNull();
        } finally {
            await dead.close();
        }
    });
});
