/** Reading and writing settings files: config files a person names, and their personal settings. */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { CrawlOptions } from '../crawler/types.js';
import { parseAuthSetting } from '../credentials/spec.js';
import { UsageError } from '../sessions/launch.js';
import { parseConfig } from './parse.js';

const fileError = (path: string, err: unknown): UsageError => new UsageError(`${path}: ${err instanceof Error ? err.message : String(err)}`);

/** A path as typed in the interface, where no shell expands `~/`. */
export function resolveUserPath(input: string, home: string = os.homedir(), cwd: string = process.cwd()): string {
    const path = input.trim();
    return path.startsWith('~/') ? join(home, path.slice(2)) : resolve(cwd, path);
}

/** The settings in a file; throws a UsageError naming the file when it can't be read or has a bad value. */
export function readConfigFile(path: string): Partial<CrawlOptions> {
    if (!existsSync(path)) throw new UsageError(`${path}: file not found`);
    let json: string;
    try {
        json = readFileSync(path, 'utf8');
    } catch (err) {
        throw fileError(path, err);
    }
    const options = parseConfig(json, path);
    if (options.auth) options.auth = parseAuthSetting(options.auth, dirname(resolve(path)));
    return options;
}

/** Save every setting, so the file means the same even if a built-in default changes later. */
export function saveConfigFile(path: string, options: CrawlOptions): void {
    const json = toJson(path, options);
    if (!existsSync(dirname(path))) throw new UsageError(`${dirname(path)}: folder not found`);
    replaceFile(path, json);
}

/**
 * Save only the settings that differ from the built-in defaults, so later improvements to the others apply.
 * Never credentials: they would follow the person to every site.
 */
export function savePersonalConfig(path: string, options: CrawlOptions): void {
    // Every setting is checked, not just those written.
    toJson(path, options);
    const changed = Object.entries(options).filter(([key, value]) => key !== 'auth' && !isDeepStrictEqual(value, DEFAULT_CRAWL_OPTIONS[key as keyof CrawlOptions]));
    const json = toJson(path, Object.fromEntries(changed));
    try {
        mkdirSync(dirname(path), { recursive: true });
    } catch (err) {
        throw fileError(path, err);
    }
    replaceFile(path, json);
}

/** The file's text, refused unless it would load again. */
function toJson(path: string, options: Partial<CrawlOptions>): string {
    const json = `${JSON.stringify(options, null, 2)}\n`;
    parseConfig(json, path);
    return json;
}

/** Write beside the file, then rename over it: an interrupted save can't leave half a file. Follows a symlink. */
function replaceFile(path: string, text: string): void {
    let temporary: string | undefined;
    try {
        const exists = existsSync(path);
        const target = exists ? realpathSync(path) : path;
        temporary = `${target}.${process.pid}.tmp`;
        writeFileSync(temporary, text, { flag: 'wx' });
        if (exists) chmodSync(temporary, statSync(target).mode);
        renameSync(temporary, target);
    } catch (err) {
        if (temporary !== undefined) rmSync(temporary, { force: true });
        throw fileError(path, err);
    }
}
