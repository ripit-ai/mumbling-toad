import { lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { UsageError } from '../sessions/launch.js';
import { tmpDir } from '../storage/test-helpers.js';
import { readConfigFile, resolveUserPath, saveConfigFile, savePersonalConfig } from './files.js';

const EDITED = { ...DEFAULT_CRAWL_OPTIONS, maxPages: 50 };

describe('resolveUserPath', () => {
    it.each([
        ['~/a.json', '/home/u/a.json'],
        ['a.json', '/w/a.json'],
        ['/x/a.json', '/x/a.json'],
        [' a.json ', '/w/a.json'],
    ])('%j → %s', (input, expected) => {
        expect(resolveUserPath(input, '/home/u', '/w').replace(/^[A-Z]:/, '')).toBe(normalize(expected));
    });
});

describe('settings files', () => {
    let dir: string;
    let path: string;
    beforeEach(() => {
        dir = tmpDir();
        path = join(dir, 'client.json');
    });

    it('saves every setting to a config file and reads them back', () => {
        saveConfigFile(path, EDITED);
        expect(readConfigFile(path)).toEqual(EDITED);
        expect(readdirSync(dir)).toEqual(['client.json']);
    });

    it('saves only what differs from the defaults to the personal file, creating its folder', () => {
        const personal = join(dir, 'a', 'b', 'config.json');
        savePersonalConfig(personal, EDITED);
        expect(readFileSync(personal, 'utf8')).toBe('{\n  "maxPages": 50\n}\n');
        savePersonalConfig(personal, { ...DEFAULT_CRAWL_OPTIONS, viewport: { ...DEFAULT_CRAWL_OPTIONS.viewport } });
        expect(readFileSync(personal, 'utf8')).toBe('{}\n');
    });

    it.each([['saveConfigFile', saveConfigFile], ['savePersonalConfig', savePersonalConfig]])('%s refuses a bad value and leaves the file alone', (_name, save) => {
        writeFileSync(path, 'before');
        expect(() => save(path, { ...EDITED, maxConcurrency: 0 })).toThrow(/"maxConcurrency" must be between 1 and 50/);
        expect(readFileSync(path, 'utf8')).toBe('before');
        expect(readdirSync(dir)).toEqual(['client.json']);
    });

    it('saves through a symlink, keeping the link', () => {
        mkdirSync(join(dir, 'dotfiles'));
        const target = join(dir, 'dotfiles', 'real.json');
        writeFileSync(target, '{}');
        symlinkSync(target, path);
        savePersonalConfig(path, EDITED);
        expect(lstatSync(path).isSymbolicLink()).toBe(true);
        expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ maxPages: 50 });
    });

    it('names a file that is missing or is a folder', () => {
        expect(() => readConfigFile(path)).toThrow(new UsageError(`${path}: file not found`));
        expect(() => readConfigFile(dir)).toThrow(UsageError);
        expect(() => readConfigFile(dir)).toThrow(dir);
    });

    it('refuses to save into a missing folder, creating nothing', () => {
        const missing = join(dir, 'nope');
        expect(() => saveConfigFile(join(missing, 'x.json'), EDITED)).toThrow(UsageError);
        expect(() => saveConfigFile(join(missing, 'x.json'), EDITED)).toThrow(missing);
        expect(readdirSync(dir)).toEqual([]);
    });
});

describe('credentials in settings files', () => {
    const auth = { hosts: ['api.e.com'], headers: { 'X-A': '${A}' }, clientCertificate: { pfx: 'c.p12' } };
    it('take paths from the config file\u2019s folder, and load again after saving', () => {
        const path = join(tmpDir(), 'client.json');
        writeFileSync(path, JSON.stringify({ auth }));
        const loaded = readConfigFile(path);
        expect(loaded.auth).toEqual({ ...auth, clientCertificate: { pfx: join(dirname(path), 'c.p12') } });
        const copy = join(tmpDir(), 'copy.json');
        saveConfigFile(copy, { ...DEFAULT_CRAWL_OPTIONS, ...loaded });
        expect(readConfigFile(copy).auth).toEqual(loaded.auth);
        saveConfigFile(copy, DEFAULT_CRAWL_OPTIONS);
        expect(readConfigFile(copy).auth).toBeNull();
    });
    it('are never saved as personal defaults', () => {
        const path = join(tmpDir(), 'config.json');
        savePersonalConfig(path, { ...DEFAULT_CRAWL_OPTIONS, maxPages: 5, auth });
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ maxPages: 5 });
    });
    it('are named when wrong, and a syntax error doesn\u2019t quote the file', () => {
        const path = join(tmpDir(), 'client.json');
        writeFileSync(path, '{"auth": {"header": {}}}');
        expect(() => readConfigFile(path)).toThrow(`${path}: "auth": unknown key "header"`);
        writeFileSync(path, '{"auth": {"headers": {"X": hunter2}}}');
        expect(() => readConfigFile(path)).toThrow(`${path}: not valid JSON`);
        expect(() => readConfigFile(path)).not.toThrow('hunter2');
    });
});
