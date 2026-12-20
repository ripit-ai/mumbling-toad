/** Which settings a run uses: the built-in defaults, with a config file or the person's own settings on top. */
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { CrawlOptions } from '../crawler/types.js';
import { readAuthFile, type AuthSetting } from '../credentials/spec.js';
import { UsageError, type LaunchPlan } from '../sessions/launch.js';
import { readConfigFile } from './files.js';

export interface Settings {
    /** The complete settings for a new crawl. */
    options: CrawlOptions;
    /** Only what the config file set: resume and restart apply a subset of these. */
    fromFile: Partial<CrawlOptions>;
    /** From `--auth`: replaces the credentials of a session being resumed or restarted. */
    authOverride: AuthSetting | null;
    /** Where `options` came from, as shown in Options. */
    source: string;
}

export const PERSONAL_SOURCE = 'your defaults';

export const BUILT_IN_SETTINGS: Settings = { options: DEFAULT_CRAWL_OPTIONS, fromFile: {}, authOverride: null, source: 'built-in defaults' };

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
    /** `--auth <file>` */
    authPath?: string | undefined;
}): Settings {
    const settings = withoutAuthFlag(input);
    if (input.authPath === undefined) return settings;
    if (!['new', 'resume', 'restart'].includes(input.launch)) throw new UsageError('--auth applies only to a crawl');
    const auth = { file: resolve(input.authPath) };
    // Report a mistake in it now; its secrets are read when the crawl starts.
    readAuthFile(auth.file);
    return { ...settings, options: { ...settings.options, auth }, authOverride: auth };
}

function withoutAuthFlag(input: Omit<Parameters<typeof resolveSettings>[0], 'authPath'>): Settings {
    const { configPath, headless, launch, personalPath } = input;
    if (configPath !== undefined) {
        if (!headless && (launch === 'list' || launch === 'delete')) throw new UsageError('--config applies only to a crawl');
        // A stored session keeps its own settings; the interface asks for the few that may change.
        if (!headless && launch !== 'new') throw new UsageError('--config with --resume, --restart or --open needs --headless');
        const fromFile = readConfigFile(configPath);
        return { options: { ...DEFAULT_CRAWL_OPTIONS, ...fromFile }, fromFile, authOverride: null, source: basename(configPath) };
    }
    if (headless || launch !== 'new' || !existsSync(personalPath)) return BUILT_IN_SETTINGS;
    const personal = readConfigFile(personalPath);
    if (personal.auth) {
        throw new UsageError(`${personalPath}: credentials can't be part of your personal defaults, which apply to every site. Use --config <file> or --auth <file>`);
    }
    return { options: { ...DEFAULT_CRAWL_OPTIONS, ...personal }, fromFile: {}, authOverride: null, source: PERSONAL_SOURCE };
}
