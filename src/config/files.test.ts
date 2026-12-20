import { lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
        expect(resolveUserPath(input, '/home/u', '/w')).toBe(expected);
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
