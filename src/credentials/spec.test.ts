import { chmodSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tmpFile } from '../storage/test-helpers.js';
import { authLabel, directSecrets, hideDirectValues, parseAuthSetting, readAuthFile } from './spec.js';

const EXAMPLE = {
    hosts: ['api.staging.example.com'],
    headers: { 'CF-Access-Client-Id': '${CF_ID}', 'CF-Access-Client-Secret': '${CF_SECRET}' },
    basicAuth: { username: 'audit', password: '${STAGING_PASSWORD}' },
    clientCertificate: { cert: 'client.pem', key: '/k/client.key', passphrase: '${KEY_PASSPHRASE}' },
};

describe('parseAuthSetting', () => {
    it('accepts every kind of credential, with paths made absolute', () => {
        expect(parseAuthSetting(EXAMPLE, '/w')).toEqual({
            ...EXAMPLE, clientCertificate: { cert: resolve('/w/client.pem'), key: resolve('/k/client.key'), passphrase: '${KEY_PASSPHRASE}' },
        });
        expect(parseAuthSetting({ clientCertificate: { pfx: 'c.p12' } }, '/w')).toEqual({ clientCertificate: { pfx: resolve('/w/c.p12') } });
        expect(parseAuthSetting({ file: 'a.json' }, '/w')).toEqual({ file: resolve('/w/a.json') });
        expect(parseAuthSetting({ hosts: ['http://local:8080', 'a.com:444'] }, '/w')).toEqual({ hosts: ['http://local:8080', 'a.com:444'] });
    });

    const S = 'hunter2';
    it.each([
        [[], 'must be an object'],
        [{ header: {} }, 'unknown key "header"'],
        [{ file: 'a.json', headers: {} }, '"file" can\'t be combined'],
        [{ file: '' }, '"file"'],
        [{ clientCertificate: { cert: 'a' } }, '"clientCertificate"'],
        [{ clientCertificate: { pfx: 'a', cert: 'b' } }, '"clientCertificate"'],
        [{ clientCertificate: { pfx: 'a', passphrase: 5 } }, '"clientCertificate"'],
        [{ basicAuth: { username: 'a' } }, '"basicAuth"'],
        [{ basicAuth: { username: 'a:b', password: S } }, '"basicAuth"'],
        [{ headers: { 'X Y': S } }, 'header name "X Y"'],
        [{ headers: { X: `${S}\r\nHost: x` } }, 'header "X"'],
        [{ headers: { X: '' } }, 'header "X"'],
        [{ headers: { X: 5 } }, 'header "X"'],
        ...['Host', 'user-agent', 'CONTENT-LENGTH', 'Connection', 'Transfer-Encoding'].map((h) => [{ headers: { [h]: S } }, `header "${h}"`] as [unknown, string]),
        [{ headers: { X: S, x: S } }, 'header "x"'],
        [{ headers: { authorization: S }, basicAuth: { username: 'a', password: S } }, '"basicAuth"'],
        [{ headers: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-${i}`, 'a'])) }, 'at most 20'],
        [{ hosts: 'a.com' }, '"hosts"'],
        [{ hosts: ['*.a.com'] }, '"*.a.com"'],
        [{ hosts: ['a.com/path'] }, '"a.com/path"'],
        [{ hosts: ['ftp://a.com'] }, '"ftp://a.com"'],
        [{ hosts: ['https://u:hunter2@a.com'] }, 'host'],
    ])('refuses %j without repeating a secret', (value, message) => {
        let error = '';
        try {
            parseAuthSetting(value, '/w');
        } catch (err) {
            error = (err as Error).message;
        }
        expect(error).toContain(message);
        expect(error).not.toContain(S);
    });
});

describe('readAuthFile', () => {
    it('reads a file, with paths relative to it', () => {
        const path = tmpFile('a.json');
        writeFileSync(path, '\ufeff{"clientCertificate": {"pfx": "c.p12"}}');
        chmodSync(path, 0o600);
        expect(readAuthFile(path)).toEqual({ clientCertificate: { pfx: join(dirname(path), 'c.p12') } });
    });

    it('names the file in errors, and never quotes its text', () => {
        expect(() => readAuthFile('/nope/a.json')).toThrow('/nope/a.json: file not found');
        const path = tmpFile('a.json');
        writeFileSync(path, '{"headers": {"X": hunter2}}');
        expect(() => readAuthFile(path)).toThrow(`${path}: not valid JSON`);
        expect(() => readAuthFile(path)).not.toThrow('hunter2');
        writeFileSync(path, '{"file": "b.json"}');
        expect(() => readAuthFile(path)).toThrow(`${path}: unknown key "file"`);
    });
});

describe('directSecrets', () => {
    it('names secret-looking fields that hold a value instead of a reference', () => {
        expect(directSecrets({
            headers: {
                Authorization: 'Bearer abc', Cookie: 'a=b', 'X-Vercel-Protection-BYPASS': 'x', 'X-Env': 'staging',
                'CF-Access-Client-Id': 'x', 'CF-Access-Client-Secret': '${S}', 'X-Token': 'a${S}',
            },
            basicAuth: { username: 'u', password: 'p' },
            clientCertificate: { pfx: '/c', passphrase: 'p' },
        })).toEqual(['header Authorization', 'header Cookie', 'header X-Vercel-Protection-BYPASS', 'basicAuth password', 'clientCertificate passphrase']);
        expect(directSecrets(EXAMPLE)).toEqual([]);
    });
});

describe('hideDirectValues', () => {
    it('keeps only references, names, hosts and paths', () => {
        expect(hideDirectValues({
            hosts: ['a.com'],
            headers: { A: '${A}', B: 'Bearer ${A}', C: 'abc', D: 'abc${A}', E: 'staging' },
            basicAuth: { username: 'u', password: 'p' },
            clientCertificate: { pfx: '/c', passphrase: '${P}' },
        })).toEqual({
            hosts: ['a.com'],
            headers: { A: '${A}', B: 'Bearer ${A}', C: '(hidden)', D: '(hidden)', E: '(hidden)' },
            basicAuth: { username: 'u', password: '(hidden)' },
            clientCertificate: { pfx: '/c', passphrase: '${P}' },
        });
        expect(hideDirectValues({ file: '/a.json' })).toEqual({ file: '/a.json' });
    });
});

describe('authLabel', () => {
    it.each([
        [null, 'None'],
        [{}, 'None'],
        [{ file: '/w/staging-auth.json' }, 'staging-auth.json'],
        [{ headers: { A: 'a' } }, '1 header'],
        [{ headers: { A: 'a', B: 'b' }, basicAuth: { username: 'u', password: 'p' }, clientCertificate: { pfx: '/c' } }, '2 headers, basic auth, client certificate'],
    ])('%j → %s', (auth, label) => {
        expect(authLabel(auth)).toBe(label);
    });
});
