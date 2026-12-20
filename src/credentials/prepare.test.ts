import { afterEach, describe, expect, it } from 'vitest';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { prepareCredentials } from './prepare.js';

let site: FixtureSite | undefined;
afterEach(async () => {
    await site?.close();
    site = undefined;
});
const headers = { 'X-Secret': '${S}' };
const locked = () => startFixtureSite({ '/': (req) => ({ status: req.headers['x-secret'] === 'right' ? 200 : 403 }), '/b': {} });

describe('prepareCredentials', () => {
    it('does nothing without credentials', async () => {
        expect(await prepareCredentials({ auth: null, startUrl: 'https://e.com/', userAgent: 'bot' })).toBeNull();
    });
    it('resolves them and asks the site once', async () => {
        site = await locked();
        const run = (S: string) => prepareCredentials({ auth: { headers }, startUrl: `${site!.url}/`, userAgent: 'bot', env: { S } });
        expect((await run('right'))?.headersFor(site.url)).toEqual({ 'x-secret': 'right' });
        expect(site.requests).toHaveLength(1);
        await expect(run('wrong')).rejects.toThrow('answered 403');
    });
    it('says what goes where before it asks the site', async () => {
        site = await locked();
        const seen: string[] = [];
        await prepareCredentials({
            auth: { headers }, startUrl: `${site.url}/`, userAgent: 'bot', env: { S: 'right' },
            onDescribe: (line) => seen.push(`${line} @${site!.requests.length}`),
        });
        expect(seen).toEqual([`Credentials for ${site.url}: X-Secret (from S) @0`]);
    });
    it('checks what it is given: a stored session may come from someone else\u2019s database', async () => {
        const bad = { headers: { Host: 'x' } };
        await expect(prepareCredentials({ auth: bad, startUrl: 'https://e.com/', userAgent: 'bot' })).rejects.toThrow('header "Host"');
        await expect(prepareCredentials({ auth: 5 as never, startUrl: 'https://e.com/', userAgent: 'bot' })).rejects.toThrow('must be an object');
    });
    it('checks a list\u2019s first covered URL, and warns when there is none', async () => {
        site = await locked();
        const run = (listUrls: string[]) =>
            prepareCredentials({ auth: { headers, hosts: [site!.url] }, startUrl: listUrls[0]!, listUrls, userAgent: 'bot', env: { S: 'right' } });
        expect((await run(['https://other.test/', `${site.url}/b`]))?.warnings).toEqual([]);
        expect(site.requests.map((r) => r.path)).toEqual(['/b']);
        expect((await run(['https://other.test/']))?.warnings).toEqual([expect.stringContaining('No listed URL')]);
        await expect(prepareCredentials({ auth: { headers }, startUrl: 'https://e.com/', listUrls: ['https://e.com/'], userAgent: 'bot', env: { S: 'x' } }))
            .rejects.toThrow('"hosts"');
    });
    it('warns when the site\u2019s TLS certificate is not trusted, and still goes on', async () => {
        site = await startFixtureSite({ '/': {} }, '127.0.0.1', {});
        const run = (startUrl: string) => prepareCredentials({ auth: { headers }, startUrl, userAgent: 'bot', env: { S: 'x' } });
        expect((await run(`${site.url}/`))?.warnings).toEqual([expect.stringMatching(/127\.0\.0\.1.*certificate isn't trusted.*NODE_EXTRA_CA_CERTS/)]);
    });
});
