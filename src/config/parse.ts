/** The settings file format: a flat JSON object of crawl options, every value checked. */
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { ignoreEntryError, MAX_IGNORED } from '../spelling/ignore.js';
import { validatePattern } from '../crawler/scope.js';
import { MAX_SIDE, MIN_SIDE } from '../crawler/viewports.js';
import type { CrawlOptions } from '../crawler/types.js';
import { parseAuthSetting } from '../credentials/spec.js';
import { UsageError } from '../sessions/launch.js';
import { duplicateNameError, MAX_RULES, parseExtractionRule, parseSearchRule } from '../crawler/custom-rules.js';

type Check = (key: string, value: unknown) => void;

const fail = (message: string): never => {
    throw new UsageError(message);
};

const wholeNumber = (min: number, max?: number): Check => (key, value) => {
    if (typeof value !== 'number' || !Number.isInteger(value)) fail(`"${key}" must be a whole number`);
    const n = value as number;
    if (max !== undefined && (n < min || n > max)) fail(`"${key}" must be between ${min} and ${max}`);
    if (n < min) fail(`"${key}" must be at least ${min}`);
};
const bool: Check = (key, value) => {
    if (typeof value !== 'boolean') fail(`"${key}" must be true or false`);
};
const oneOf = (...values: string[]): Check => (key, value) => {
    if (typeof value !== 'string' || !values.includes(value)) fail(`"${key}" must be one of ${values.join(', ')}`);
};
const text: Check = (key, value) => {
    if (typeof value !== 'string' || value.trim() === '') fail(`"${key}" must be a non-empty string`);
};
const patterns: Check = (key, value) => {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) fail(`"${key}" must be a list of strings`);
    for (const src of value as string[]) {
        const error = validatePattern(src);
        if (error) fail(`"${key}" pattern ${JSON.stringify(src)}: ${error}`);
    }
};
const rules = (parser: (line: string) => object | string): Check => (key, value) => {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) fail(`"${key}" must be a list of strings`);
    const lines = value as string[];
    if (lines.length > MAX_RULES) fail(`"${key}" has more than ${MAX_RULES} rules`);
    lines.forEach((line, i) => {
        const r = parser(line);
        if (typeof r === 'string') fail(`"${key}" entry ${i + 1}: ${r}`);
    });
};
const words: Check = (key, value) => {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) fail(`"${key}" must be a list of strings`);
    const entries = value as string[];
    if (entries.length > MAX_IGNORED) fail(`"${key}" has more than ${MAX_IGNORED} entries`);
    entries.forEach((entry, i) => {
        const error = ignoreEntryError(entry);
        if (error) fail(`"${key}" entry ${i + 1}: ${error}`);
    });
};
const viewport: Check = (key, value) => {
    const v = value as Record<string, unknown> | null;
    const presets = ['large-desktop', 'medium-desktop', 'small-desktop', 'large-mobile', 'small-mobile', 'custom'];
    const ok = typeof v === 'object' && v !== null && !Array.isArray(v) && typeof v['preset'] === 'string' && presets.includes(v['preset'])
        && Number.isInteger(v['width']) && (v['width'] as number) >= MIN_SIDE && (v['width'] as number) <= MAX_SIDE
        && Number.isInteger(v['height']) && (v['height'] as number) >= MIN_SIDE && (v['height'] as number) <= MAX_SIDE
        && Object.keys(v).every((k) => ['preset', 'width', 'height'].includes(k));
    if (!ok) fail(`"${key}" must be { "preset": ${presets.join('|')}, "width": ${MIN_SIDE}-${MAX_SIDE}, "height": ${MIN_SIDE}-${MAX_SIDE} }`);
};

/** Paths in it are made absolute by readConfigFile, which knows the folder. */
const auth: Check = (key, value) => {
    if (value === null) return;
    try {
        parseAuthSetting(value, '/');
    } catch (err) {
        fail(`"${key}": ${err instanceof Error ? err.message : String(err)}`);
    }
};

const CHECKS: Record<keyof CrawlOptions, Check> = {
    maxConcurrency: wholeNumber(1, 50),
    requestDelayMs: wholeNumber(0, 600_000),
    maxPages: wholeNumber(1),
    maxDepth: wholeNumber(0),
    respectRobotsTxt: bool,
    respectMetaRobots: bool,
    readSitemaps: bool,
    autoThrottle: bool,
    crawlSitemapUrls: bool,
    renderJs: bool,
    blockAssets: bool,
    renderWaitMs: wholeNumber(0, 60_000),
    screenshots: oneOf('off', 'viewport', 'full-page'),
    accessibility: bool,
    spelling: bool,
    spellingIgnore: words,
    viewport,
    userAgent: text,
    robotsUserAgent: text,
    include: patterns,
    exclude: patterns,
    crawlScope: oneOf('subdomain', 'domain'),
    customSearch: rules(parseSearchRule),
    customExtraction: rules(parseExtractionRule),
    auth,
};

/**
 * The options a settings file sets (a subset of CrawlOptions). Throws a UsageError that starts with `source`
 * (the file, as the person knows it) and names the first bad key.
 */
export function parseConfig(json: string, source: string): Partial<CrawlOptions> {
    try {
        // Windows editors may start a file with a byte order mark, which JSON.parse refuses.
        return parse(json.replace(/^\ufeff/, ''));
    } catch (err) {
        if (err instanceof UsageError) throw new UsageError(`${source}: ${err.message}`);
        throw err;
    }
}

function parse(json: string): Partial<CrawlOptions> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch (err) {
        // The message may end with the text around the mistake, which could be a secret: keep what comes before it.
        const why = (err instanceof Error ? err.message : String(err)).replace(/,? (?:\.\.\.)?".*$/s, '');
        return fail(`not valid JSON (${why})`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return fail('must be a JSON object of crawl options');
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
        const check = (CHECKS as Record<string, Check>)[key];
        if (!check) fail(`unknown option "${key}" (known: ${Object.keys(DEFAULT_CRAWL_OPTIONS).join(', ')})`);
        check!(key, value);
        out[key] = value;
    }
    const names = [...((out['customSearch'] as string[] | undefined) ?? []), ...((out['customExtraction'] as string[] | undefined) ?? [])]
        .map((line) => line.slice(0, line.indexOf(':')).trim());
    const dup = duplicateNameError(names);
    if (dup) fail(dup);
    return out as Partial<CrawlOptions>;
}
