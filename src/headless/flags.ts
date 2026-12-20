/** Which run the command line asks for: headless or not, and headless mode's own flags. */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXPORT_CHOICE_IDS, type ExportChoice } from '../export/index.js';
import { UsageError } from '../sessions/launch.js';
import type { FailOn } from './run.js';

export interface HeadlessFlags {
    headless?: boolean;
    export?: string;
    outputDir?: string;
    failOn?: string;
    config?: string;
    maxPages?: string;
    compareWith?: string;
    failOnNew?: string;
}

/** An `--export` id: a whole-session export, or the comparison (with `--compare-with`). */
export type HeadlessExport = ExportChoice | 'compare';

export interface HeadlessSettings {
    headless: boolean;
    exports: HeadlessExport[];
    outputDir: string;
    failOn: FailOn | null;
    maxPages: number | null;
    /** A session id, or the latest earlier session of the same site (resolved after the crawl). */
    compareWith: number | 'previous' | null;
    failOnNew: FailOn | null;
}

const PRIORITIES = ['high', 'medium', 'low'];

const HEADLESS_ONLY = [
    ['export', '--export'], ['outputDir', '--output-dir'], ['failOn', '--fail-on'], ['config', '--config'], ['maxPages', '--max-pages'],
    ['compareWith', '--compare-with'], ['failOnNew', '--fail-on-new'],
] as const;

/**
 * Headless when `--headless` is given, or when stdout is not a terminal and a crawl or export was asked for
 * (`crawlRequested`). Headless-only flags without headless mode are refused rather than ignored.
 */
export function resolveHeadless(flags: HeadlessFlags, isTty: boolean, crawlRequested: boolean): HeadlessSettings {
    const headless = flags.headless === true || (!isTty && crawlRequested);
    if (!headless) {
        for (const [key, name] of HEADLESS_ONLY) {
            if (flags[key] !== undefined) throw new UsageError(`${name} needs --headless`);
        }
        return { headless, exports: [], outputDir: process.cwd(), failOn: null, maxPages: null, compareWith: null, failOnNew: null };
    }
    let compareWith: HeadlessSettings['compareWith'] = null;
    if (flags.compareWith !== undefined) {
        const v = flags.compareWith.trim();
        if (v === 'previous') compareWith = 'previous';
        else if (/^\d+$/.test(v) && Number(v) > 0) compareWith = Number(v);
        else throw new UsageError('--compare-with expects a session id or "previous"');
    }
    let failOnNew: FailOn | null = null;
    if (flags.failOnNew !== undefined) {
        if (compareWith === null) throw new UsageError('--fail-on-new needs --compare-with');
        if (!PRIORITIES.includes(flags.failOnNew)) throw new UsageError('--fail-on-new expects high, medium or low');
        failOnNew = flags.failOnNew as FailOn;
    }
    const ids: readonly string[] = [...EXPORT_CHOICE_IDS, 'compare'];
    const exports: HeadlessExport[] = [];
    for (const raw of (flags.export ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!ids.includes(raw)) throw new UsageError(`unknown export "${raw}" (choose from ${ids.join(', ')})`);
        if (raw === 'compare' && compareWith === null) throw new UsageError('--export compare needs --compare-with');
        if (!exports.includes(raw as HeadlessExport)) exports.push(raw as HeadlessExport);
    }
    const outputDir = resolve(flags.outputDir ?? process.cwd());
    if (!existsSync(outputDir) || !statSync(outputDir).isDirectory()) throw new UsageError(`--output-dir ${flags.outputDir} does not exist`);
    let failOn: FailOn | null = null;
    if (flags.failOn !== undefined) {
        if (!['high', 'medium', 'low'].includes(flags.failOn)) throw new UsageError('--fail-on expects high, medium or low');
        failOn = flags.failOn as FailOn;
    }
    let maxPages: number | null = null;
    if (flags.maxPages !== undefined) {
        if (!/^\d+$/.test(flags.maxPages.trim()) || Number(flags.maxPages) < 1) {
            throw new UsageError('--max-pages expects a whole number of at least 1');
        }
        maxPages = Number(flags.maxPages);
    }
    return { headless, exports, outputDir, failOn, maxPages, compareWith, failOnNew };
}
