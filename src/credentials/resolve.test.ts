import { chmodSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tmpFile } from '../storage/test-helpers.js';
import { resolveCredentials } from './resolve.js';

const certs = resolve(import.meta.dirname, '../test-support/certs');
const START = 'https://s.example.com/';
const headers = { headers: { 'X-A': 'a' } };

describe('references', () => {
    const authorization = (value: string | undefined) =>
        resolveCredentials({ headers: { Authorization: 'Bearer ${TOKEN}' } }, START, { TOKEN: value }).headersFor(START);
    it('are filled in from the environment, without a trailing line break', () => {
        expect(authorization('abc')).toEqual({ authorization: 'Bearer abc' });
        expect(authorization('abc\r\n')).toEqual({ authorization: 'Bearer abc' });
    });
    it('stop the crawl when missing or unusable, naming the variable and not its value', () => {
        expect(() => authorization(undefined)).toThrow('TOKEN is not set');
        expect(() => authorization('')).toThrow('TOKEN is not set');
        expect(() => authorization('hunter2\nb')).toThrow('TOKEN');
        expect(() => authorization('hunter2\nb')).not.toThrow('hunter2');
        expect(() => authorization('hunter2☃')).toThrow('TOKEN');
    });
    it('are not looked for inside a filled-in value', () => {
        expect(authorization('${HOME}')).toEqual({ authorization: 'Bearer ${HOME}' });
    });
});

it('sends basic auth as UTF-8', () => {
    const c = resolveCredentials({ basicAuth: { username: 'audit', password: '${P}' } }, START, { P: 'pä:ss' });
    expect(c.headersFor(START)).toEqual({ authorization: `Basic ${Buffer.from('audit:pä:ss', 'utf8').toString('base64')}` });
});

describe('covers', () => {
    const yes = true;
    const no = false;
    it.each<[string | null, string[] | undefined, string, boolean]>([
        [START, undefined, 'https://s.example.com/x', yes],
        [START, undefined, 'https://S.example.com./x', yes],
        [START, undefined, 'https://www.s.example.com/', yes],
        [START, undefined, 'http://s.example.com/', no],
        [START, undefined, 'https://s.example.com:8443/', no],
        [START, undefined, 'https://api.s.example.com/', no],
        [START, undefined, 'https://s.example.com.evil.com/', no],
        [START, undefined, 'https://s.example.com@evil.com/', no],
        [START, undefined, 'not a url', no],
        ['http://s.example.com/', undefined, 'https://s.example.com/', yes],
        ['http://s.example.com/', undefined, 'http://www.s.example.com/', yes],
        ['http://s.example.com:8080/', undefined, 'http://s.example.com:8080/', yes],
        ['http://s.example.com:8080/', undefined, 'https://s.example.com/', no],
        ['https://s.example.com:8443/', undefined, 'https://s.example.com/', no],
        [START, ['api.example.com'], 'https://api.example.com/', yes],
        [START, ['api.example.com'], 'http://api.example.com/', no],
        [START, ['api.example.com'], 'https://www.api.example.com/', no],
        [START, ['api.example.com:444'], 'https://api.example.com:444/', yes],
        [START, ['http://local:8080'], 'http://local:8080/', yes],
        [START, ['http://local:8080'], 'https://local:8080/', no],
        [null, ['api.example.com'], 'https://api.example.com/', yes],
    ])('start %s, hosts %j: %s → %s', (start, hosts, url, covered) => {
        const c = resolveCredentials({ ...headers, ...(hosts ? { hosts } : {}) }, start);
        expect(c.covers(url)).toBe(covered);
        expect(c.headersFor(url)).toEqual(covered ? { 'x-a': 'a' } : null);
    });

    it('needs hosts for a list crawl', () => {
        expect(() => resolveCredentials(headers, null)).toThrow('A list crawl needs "hosts" in its credentials');
    });
});

describe('client certificates', () => {
    const load = (clientCertificate: object, env = {}) =>
        resolveCredentials({ clientCertificate } as Parameters<typeof resolveCredentials>[0], START, env);
    const pem = { cert: join(certs, 'client.pem'), key: join(certs, 'client.key') };
    const pfx = join(certs, 'client.p12');

    it('load from PEM or PFX, for https origins only', () => {
        const c = load(pem);
        expect(c.certificateFor(START)?.cert).toBeInstanceOf(Buffer);
        expect(c.certificateFor('http://s.example.com/')).toBeNull();
        expect(c.certificateFor('https://other.com/')).toBeNull();
        expect(c.headersFor(START)).toBeNull();
        expect(c.certificateOrigins().map((o) => o.origin)).toEqual(['https://s.example.com', 'https://www.s.example.com']);
        expect(load({ pfx, passphrase: '${P}' }, { P: 'test-passphrase' }).certificateFor(START)).toMatchObject({ passphrase: 'test-passphrase' });
    });
    it('are refused, naming the file, when unusable', () => {
        expect(() => load({ pfx, passphrase: 'hunter2' })).toThrow(pfx);
        expect(() => load({ pfx, passphrase: 'hunter2' })).not.toThrow('hunter2');
        expect(() => load({ ...pem, key: '/nope/k.pem' })).toThrow('/nope/k.pem: file not found');
        expect(() => load({ ...pem, key: join(certs, 'server.key') })).toThrow(pem.cert);
    });
});

describe('what the log says', () => {
    const auth = { headers: { 'CF-Access-Client-Id': 'id-1', 'CF-Access-Client-Secret': '${CF_SECRET}' }, basicAuth: { username: 'u', password: 'hunter2' } };
    it('describes what goes where, never a value', () => {
        const c = resolveCredentials(auth, START, { CF_SECRET: 'hunter3' });
        expect(c.description).toEqual([
            'Credentials for https://s.example.com, https://www.s.example.com: CF-Access-Client-Id, CF-Access-Client-Secret (from CF_SECRET), basic auth',
        ]);
        expect([...c.description, ...c.warnings].join()).not.toMatch(/hunter|id-1/);
    });
    it('warns about secrets written in settings, and suggests the alternatives', () => {
        const { warnings } = resolveCredentials(auth, START, { CF_SECRET: 'x' });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('basicAuth password');
        expect(warnings[0]).toContain('crawl database');
        expect(warnings[0]).toContain('${NAME}');
        expect(warnings[0]).toContain('--auth <file>');
    });
    it.skipIf(process.platform === 'win32')('warns about a credentials file only when other users can read it', () => {
        const file = tmpFile('a.json');
        writeFileSync(file, JSON.stringify({ basicAuth: { username: 'u', password: 'p' } }));
        chmodSync(file, 0o600);
        expect(resolveCredentials({ file }, START).warnings).toEqual([]);
        chmodSync(file, 0o644);
        expect(resolveCredentials({ file }, START).warnings).toEqual([expect.stringContaining(`${file} can be read by other users`)]);
    });
});
