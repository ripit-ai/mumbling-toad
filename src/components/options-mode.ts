import type { CrawlOptions, CrawlScope, ScreenshotMode } from '../crawler/types.js';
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

/** The options with a field of their own: credentials are set in a file. */
export type FieldKey = Exclude<keyof CrawlOptions, 'auth'>;

const RUNTIME_FIELDS: ('maxPages' | 'maxConcurrency' | 'requestDelayMs')[] = ['maxPages', 'maxConcurrency', 'requestDelayMs'];
export const ALL_FIELDS: FieldKey[] = [
  'maxConcurrency',
  'requestDelayMs',
  'maxPages',
  'maxDepth',
  'respectRobotsTxt',
  'respectMetaRobots',
  'readSitemaps',
  'autoThrottle',
  'crawlSitemapUrls',
  'renderJs',
  'blockAssets',
  'renderWaitMs',
  'screenshots',
  'viewport',
  'accessibility',
  'spelling',
  'spellingIgnore',
  'userAgent',
  'robotsUserAgent',
  'crawlScope',
  'include',
  'exclude',
  'customSearch',
  'customExtraction',
];

export function editableFields(mode: OptionsMode): FieldKey[] {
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
  for (const key of RUNTIME_FIELDS) {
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

export type OptionsSection = 'crawl' | 'scope' | 'requests' | 'browser' | 'content' | 'custom';

export const OPTIONS_SECTIONS: readonly { id: OptionsSection; label: string; fields: FieldKey[] }[] = [
  { id: 'crawl', label: 'Crawl', fields: ['maxConcurrency', 'requestDelayMs', 'autoThrottle', 'maxPages', 'maxDepth'] },
  { id: 'scope', label: 'Scope', fields: ['crawlScope', 'include', 'exclude', 'readSitemaps', 'crawlSitemapUrls'] },
  { id: 'requests', label: 'Requests', fields: ['userAgent', 'respectRobotsTxt', 'respectMetaRobots', 'robotsUserAgent'] },
  { id: 'browser', label: 'Browser', fields: ['renderJs', 'blockAssets', 'renderWaitMs', 'screenshots', 'viewport', 'accessibility'] },
  { id: 'content', label: 'Content', fields: ['spelling', 'spellingIgnore'] },
  { id: 'custom', label: 'Custom', fields: ['customSearch', 'customExtraction'] },
];

/** The section after (1) or before (-1) the current one, wrapping around. */
export function nextSection(current: OptionsSection, dir: 1 | -1): OptionsSection {
  const i = OPTIONS_SECTIONS.findIndex((s) => s.id === current);
  return OPTIONS_SECTIONS[(i + dir + OPTIONS_SECTIONS.length) % OPTIONS_SECTIONS.length]!.id;
}

/** True when a field can't be changed: not editable in this mode, or a Browser field while rendering is off. */
export function fieldLocked(key: FieldKey, mode: OptionsMode, options: CrawlOptions): boolean {
  if (!editableFields(mode).includes(key)) return true;
  const browser = OPTIONS_SECTIONS.find((s) => s.id === 'browser')!.fields;
  return key !== 'renderJs' && browser.includes(key) && !options.renderJs;
}

const SCREENSHOT_MODES: ScreenshotMode[] = ['off', 'viewport', 'full-page'];

export function screenshotLabel(m: ScreenshotMode): string {
  return m === 'off' ? 'Off' : m === 'viewport' ? 'Viewport' : 'Full page';
}

/** The next (1) or previous (-1) screenshot mode, cycling off, viewport, full-page. */
export function stepScreenshots(m: ScreenshotMode, dir: 1 | -1): ScreenshotMode {
  const i = SCREENSHOT_MODES.indexOf(m);
  return SCREENSHOT_MODES[(i + dir + SCREENSHOT_MODES.length) % SCREENSHOT_MODES.length]!;
}

export function renderJsLabel(on: boolean): string {
  return on ? 'On (headless Chromium)' : 'Off';
}

export const BROWSER_MEMORY_NOTE = 'Each browser page uses about 100–300 MB of memory.';

/** Longest "Wait for network idle" value, in milliseconds. */
export const MAX_RENDER_WAIT_MS = 60000;
export const WAIT_ERROR = 'Wait must be a whole number, 0–60000';

/** Parses the "Wait for network idle (ms)" field: a whole number from 0 to 60000. */
export function parseRenderWait(text: string): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: WAIT_ERROR };
  const value = Number(trimmed);
  return value > MAX_RENDER_WAIT_MS ? { ok: false, error: WAIT_ERROR } : { ok: true, value };
}
