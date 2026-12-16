/**
 * User-Agent presets: lookup and ←/→ cycling for the Options screen.
 */

import { UA_PRESETS, type UaPreset } from '../constants.js';
import type { CrawlOptions } from './types.js';

export { UA_PRESETS, type UaPreset };

type UaFields = Pick<CrawlOptions, 'userAgent' | 'robotsUserAgent'>;

/** The preset whose UA string is `current.userAgent`, or undefined for a custom UA. */
export function presetFor(current: Pick<CrawlOptions, 'userAgent'>): UaPreset | undefined {
    return UA_PRESETS.find((p) => p.userAgent === current.userAgent);
}

/**
 * The next (dir 1) or previous (dir -1) preset's UA string and robots.txt token, wrapping around.
 * A custom UA moves to the first preset (dir 1) or the last (dir -1).
 */
export function cyclePreset(current: UaFields, dir: 1 | -1): UaFields {
    const n = UA_PRESETS.length;
    const index = UA_PRESETS.findIndex((p) => p.userAgent === current.userAgent);
    const nextIndex = index === -1 ? (dir === 1 ? 0 : n - 1) : (index + dir + n) % n;
    const next = UA_PRESETS[nextIndex]!;
    return { userAgent: next.userAgent, robotsUserAgent: next.robotsUserAgent };
}
