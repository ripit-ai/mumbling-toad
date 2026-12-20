import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { UsageError } from '../sessions/launch.js';
import { tmpDir } from '../storage/test-helpers.js';
import { resolveSettings, sourceLabel } from './settings.js';

describe('sourceLabel', () => {
    it('says when the settings were edited, until the edit is undone', () => {
        const settings = { options: DEFAULT_CRAWL_OPTIONS, source: 'your defaults' };
        expect(sourceLabel(settings, { ...DEFAULT_CRAWL_OPTIONS })).toBe('your defaults');
        expect(sourceLabel(settings, { ...DEFAULT_CRAWL_OPTIONS, include: ['/a/'] })).toBe('your defaults (edited)');
        expect(sourceLabel(settings, { ...DEFAULT_CRAWL_OPTIONS, include: [] })).toBe('your defaults');
    });
});

describe('resolveSettings', () => {
    let personalPath: string;
    let configPath: string;
    beforeEach(() => {
        const dir = tmpDir();
        personalPath = join(dir, 'config.json');
        configPath = join(dir, 'client.json');
        writeFileSync(personalPath, '{"maxPages": 50}');
        writeFileSync(configPath, '{"maxDepth": 2}');
    });

    it.each([
        { headless: false, config: false, maxPages: 50, maxDepth: 10, source: 'your defaults' },
        { headless: false, config: true, maxPages: 10_000, maxDepth: 2, source: 'client.json' },
        { headless: true, config: false, maxPages: 10_000, maxDepth: 10, source: 'built-in defaults' },
        { headless: true, config: true, maxPages: 10_000, maxDepth: 2, source: 'client.json' },
    ])('headless $headless, config $config: $source', ({ headless, config, maxPages, maxDepth, source }) => {
        const s = resolveSettings({ configPath: config ? configPath : undefined, headless, launch: 'new', personalPath });
        expect(s.options).toEqual({ ...DEFAULT_CRAWL_OPTIONS, maxPages, maxDepth });
        expect(s.source).toBe(source);
        expect(s.fromFile).toEqual(config ? { maxDepth: 2 } : {});
    });

    it('uses the built-in defaults without a personal file', () => {
        const s = resolveSettings({ configPath: undefined, headless: false, launch: 'new', personalPath: `${personalPath}.none` });
        expect(s).toEqual({ options: DEFAULT_CRAWL_OPTIONS, source: 'built-in defaults', fromFile: {}, authOverride: null });
    });

    it('puts --auth in place of the config file\u2019s credentials, and offers it to resume and restart', () => {
        const authPath = join(dirname(configPath), 'auth.json');
        writeFileSync(authPath, '{"headers": {"X-A": "a"}}');
        writeFileSync(configPath, '{"auth": {"headers": {"X-B": "b"}}}');
        const run = (over: Partial<Parameters<typeof resolveSettings>[0]>) =>
            resolveSettings({ configPath: undefined, headless: false, launch: 'new', personalPath, authPath, ...over });
        expect(run({ authPath: undefined, configPath }).options.auth).toEqual({ headers: { 'X-B': 'b' } });
        expect(run({ configPath }).options.auth).toEqual({ file: authPath });
        expect(run({}).source).toBe('your defaults');
        for (const headless of [true, false]) {
            for (const launch of ['resume', 'restart'] as const) expect(run({ headless, launch }).authOverride).toEqual({ file: authPath });
            for (const launch of ['open', 'list', 'delete'] as const) expect(() => run({ headless, launch })).toThrow('--auth applies only to a crawl');
        }
        writeFileSync(authPath, '{"header": {}}');
        expect(() => run({})).toThrow(`${authPath}: unknown key "header"`);
    });

    it('refuses credentials in the personal defaults', () => {
        writeFileSync(personalPath, '{"auth": {"headers": {"X-A": "a"}}}');
        expect(() => resolveSettings({ configPath: undefined, headless: false, launch: 'new', personalPath })).toThrow(/personal defaults.*--config.*--auth/);
    });

    it('stops a new crawl in the interface on a broken personal file, and nothing else', () => {
        writeFileSync(personalPath, '{"maxPages": 0}');
        const run = (over: Partial<Parameters<typeof resolveSettings>[0]>) =>
            resolveSettings({ configPath: undefined, headless: false, launch: 'new', personalPath, ...over });
        expect(() => run({})).toThrow(new UsageError(`${personalPath}: "maxPages" must be at least 1`));
        expect(run({ configPath }).source).toBe('client.json');
        expect(run({ headless: true }).source).toBe('built-in defaults');
        for (const launch of ['open', 'resume', 'restart', 'list', 'delete'] as const) expect(run({ launch }).source).toBe('built-in defaults');
    });

    it('refuses a config file in the interface for anything but a new crawl', () => {
        for (const launch of ['resume', 'restart', 'open'] as const) {
            expect(() => resolveSettings({ configPath, headless: false, launch, personalPath }))
                .toThrow(new UsageError('--config with --resume, --restart or --open needs --headless'));
            expect(resolveSettings({ configPath, headless: true, launch, personalPath }).fromFile).toEqual({ maxDepth: 2 });
        }
        for (const launch of ['list', 'delete'] as const) {
            expect(() => resolveSettings({ configPath, headless: false, launch, personalPath })).toThrow(new UsageError('--config applies only to a crawl'));
        }
    });
});
