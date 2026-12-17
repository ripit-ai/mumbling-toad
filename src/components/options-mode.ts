import type { CrawlOptions, CrawlScope } from '../crawler/types.js';
import type { RuntimeOverrides } from '../sessions/lifecycle.js';
import { presetFor } from '../crawler/user-agents.js';
import { sanitizeForTerminal } from '../utils.js';

/**
 * How much of the Options screen can be changed:
 * - `edit`: everything (before a crawl starts).
 * - `runtime-only`: only the values a stored session may change when it is resumed or restarted.
 * - `read-only`: nothing (during a crawl; changes would only apply to the next session).
 */
export type OptionsMode = 'edit' | 'runtime-only' | 'read-only';

const RUNTIME_FIELDS: (keyof CrawlOptions)[] = ['maxPages', 'maxConcurrency', 'requestDelayMs'];
const ALL_FIELDS: (keyof CrawlOptions)[] = [
  'maxConcurrency',
  'requestDelayMs',
  'maxPages',
  'maxDepth',
  'respectRobotsTxt',
  'renderJs',
  'blockAssets',
  'renderWaitMs',
  'screenshots',
  'viewport',
  'userAgent',
  'robotsUserAgent',
  'crawlScope',
  'include',
  'exclude',
];

export function editableFields(mode: OptionsMode): (keyof CrawlOptions)[] {
  if (mode === 'edit') return [...ALL_FIELDS];
  if (mode === 'runtime-only') return [...RUNTIME_FIELDS];
  return [];
}

/** The Options screen's value for the crawl scope field. */
export function crawlScopeLabel(scope: CrawlScope): string {
  return scope === 'domain' ? 'Domain (all subdomains)' : 'Subdomain (www included)';
}

/** The other crawl scope (the field has two values, so ←, → and Enter all toggle). */
export function toggleCrawlScope(scope: CrawlScope): CrawlScope {
  return scope === 'domain' ? 'subdomain' : 'domain';
}

/** The runtime values that differ between two option sets, as overrides for resume/restart. */
export function runtimeOverrides(before: CrawlOptions, after: CrawlOptions): RuntimeOverrides {
  const out: RuntimeOverrides = {};
  for (const key of RUNTIME_FIELDS as (keyof RuntimeOverrides)[]) {
    if (after[key] !== before[key]) out[key] = after[key];
  }
  return out;
}

/** An option value as shown on screen: stored options may come from someone else's database. */
export function displayOptionValue(value: unknown): string {
  return sanitizeForTerminal(String(value));
}

/** The User-Agent field's label: the matching preset's name, or "Custom". */
export function userAgentLabel(options: Pick<CrawlOptions, 'userAgent'>): string {
  return `User-Agent (${presetFor(options)?.label ?? 'Custom'})`;
}

/** Note shown when a resumed session has already fetched as many pages as its max allows. */
export function maxPagesMessage(id: number, maxPages: number): string {
  return `Session ${id} has reached its max pages (${displayOptionValue(maxPages)}). Raise Max Pages to continue, or leave it to open read-only.`;
}
