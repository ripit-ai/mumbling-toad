/** Which settings a run uses: the built-in defaults, with a config file or the person's own settings on top. */
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { CrawlOptions } from '../crawler/types.js';
import { UsageError, type LaunchPlan } from '../sessions/launch.js';
import { readConfigFile } from './files.js';

export interface Settings {
    /** The complete settings for a new crawl. */
    options: CrawlOptions;
    /** Only what the config file set: resume and restart apply a subset of these. */
    fromFile: Partial<CrawlOptions>;
    /** Where `options` came from, as shown in Options. */
    source: string;
}

export const PERSONAL_SOURCE = 'your defaults';

export const BUILT_IN_SETTINGS: Settings = { options: DEFAULT_CRAWL_OPTIONS, fromFile: {}, source: 'built-in defaults' };

/** Where the shown settings came from, for Options: `your defaults`, or `your defaults (edited)` once changed. */
export function sourceLabel(settings: Pick<Settings, 'options' | 'source'>, current: CrawlOptions): string {
    return isDeepStrictEqual(settings.options, current) ? settings.source : `${settings.source} (edited)`;
}

/**
 * A config file replaces the personal settings rather than adding to them, so it gives the same crawl on any
 * machine. Personal settings apply only to a new crawl in the interface; other runs never read that file, so a
 * mistake in it can't stop them.
 */
export function resolveSettings(input: {
    configPath: string | undefined;
    headless: boolean;
    launch: LaunchPlan['kind'];
    personalPath: string;
}): Settings {
    const { configPath, headless, launch, personalPath } = input;
    if (configPath !== undefined) {
        if (!headless && (launch === 'list' || launch === 'delete')) throw new UsageError('--config applies only to a crawl');
        // A stored session keeps its own settings; the interface asks for the few that may change.
        if (!headless && launch !== 'new') throw new UsageError('--config with --resume, --restart or --open needs --headless');
        const fromFile = readConfigFile(configPath);
        return { options: { ...DEFAULT_CRAWL_OPTIONS, ...fromFile }, fromFile, source: basename(configPath) };
    }
    if (headless || launch !== 'new' || !existsSync(personalPath)) return BUILT_IN_SETTINGS;
    return { options: { ...DEFAULT_CRAWL_OPTIONS, ...readConfigFile(personalPath) }, fromFile: {}, source: PERSONAL_SOURCE };
}
