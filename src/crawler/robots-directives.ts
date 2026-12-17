import type { DirectiveSet, StoredDirectives } from './types.js';

/**
 * Robots directives (meta robots and X-Robots-Tag) that apply to this crawler.
 */

/** Directives that take a value after a colon, so `name: value` isn't a User-Agent prefix. */
const VALUE_DIRECTIVES = new Set(['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after']);

const BOOLEAN_DIRECTIVES = new Set(['none', 'noindex', 'nofollow', 'noarchive', 'nosnippet', 'noimageindex', 'notranslate']);
const IMAGE_PREVIEWS = new Set(['none', 'standard', 'large']);

export interface RobotsDirectives {
  noindex: boolean;
  nofollow: boolean;
}

export function emptyDirectiveSet(): DirectiveSet {
  return {
    noindex: false,
    nofollow: false,
    none: false,
    noarchive: false,
    nosnippet: false,
    noimageindex: false,
    notranslate: false,
    maxSnippet: null,
    maxImagePreview: null,
    maxVideoPreview: null,
    unavailableAfter: null,
  };
}

type Bucket = keyof StoredDirectives;

/** Whether a comma part starts with a directive we know (so it isn't the tail of an unavailable_after date). */
function startsWithKnownDirective(part: string): boolean {
  const first = part.split(/[\s;]+/, 1)[0] ?? '';
  return BOOLEAN_DIRECTIVES.has(first) || VALUE_DIRECTIVES.has(first.split(':', 1)[0] ?? '');
}

/**
 * Reads one value-joined list of directives into `set`. Commas, spaces and semicolons separate boolean
 * directives; a value directive consumes its whole comma part. A part following `unavailable_after:` that
 * isn't a known directive is the rest of a date containing commas, and is appended to it.
 *
 * `onPrefix` is called for a leading `<ua>:` prefix and returns the set that follows it (or null to drop),
 * or is omitted when prefixes aren't meaningful (meta tags).
 */
function readInto(
  text: string,
  current: () => DirectiveSet | null,
  onPrefix?: (name: string) => void,
): void {
  let afterDate = false;
  for (const raw of text.toLowerCase().split(',')) {
    let part = raw.trim();
    const wasAfterDate = afterDate;
    afterDate = false;
    if (wasAfterDate && !startsWithKnownDirective(part) && !/^[a-z0-9_-]+\s*:(?!\/\/)\s*[a-z]/.test(part)) {
      const target = current();
      if (target && target.unavailableAfter !== null && part) target.unavailableAfter += `, ${part}`;
      afterDate = true;
      continue;
    }
    // Only a leading `name:` can be a prefix. A date fragment such as `25 Jun 2026 15:00:00` doesn't
    // match, and `https://` is a URL.
    const prefix = /^([a-z0-9_-]+)\s*:(?!\/\/)\s*(.*)$/.exec(part);
    if (prefix) {
      const [, name, rest] = prefix as unknown as [string, string, string];
      if (VALUE_DIRECTIVES.has(name)) {
        const target = current();
        if (target) afterDate = readValue(target, name, rest);
        continue;
      }
      if (onPrefix) {
        onPrefix(name);
        part = rest;
      }
    }
    const target = current();
    if (!target) continue;
    for (const token of part.split(/[\s;]+/)) {
      if (token === 'none') target.none = target.noindex = target.nofollow = true;
      else if (BOOLEAN_DIRECTIVES.has(token)) target[token as 'noindex'] = true;
    }
  }
}

/** Stores a value directive; returns true if it was unavailable_after (a date that may continue). */
function readValue(target: DirectiveSet, name: string, value: string): boolean {
  const v = value.trim();
  if (name === 'unavailable_after') {
    if (v) target.unavailableAfter = v;
    return v !== '';
  }
  if (name === 'max-image-preview') {
    if (IMAGE_PREVIEWS.has(v)) target.maxImagePreview = v;
  } else if (/^-?\d+$/.test(v)) {
    target[name === 'max-snippet' ? 'maxSnippet' : 'maxVideoPreview'] = Number(v);
  }
  return false;
}

/**
 * Every robots directive that applies to this crawler, per user-agent group.
 *
 * - `metaRobots`: the contents of the meta tags that apply to every crawler (`robots` and `<token>`), comma-joined.
 * - `metaGooglebot` / `metaBingbot`: the contents of those bots' own meta tags.
 * - `xRobotsTag`: the X-Robots-Tag values, comma-joined. A `<ua>:` prefix scopes it, and the directives
 *   after it, to that crawler until the next prefix; un-prefixed values apply to everyone. Prefixes for
 *   our token go to `all`, `googlebot:` and `bingbot:` to their buckets, any other bot is dropped.
 *
 * Bot buckets are present only when a directive was read into them. Everything is case-insensitive.
 */
export function parseDirectives(input: {
  metaRobots: string;
  xRobotsTag: string;
  token: string;
  metaGooglebot?: string;
  metaBingbot?: string;
}): StoredDirectives {
  const out: StoredDirectives = { all: emptyDirectiveSet() };
  const ours = input.token.trim().toLowerCase();
  // Bot sets are filled as we go and only attached to the result if something was read into them.
  const sets: Partial<Record<Bucket, DirectiveSet>> = { all: out.all, googlebot: emptyDirectiveSet(), bingbot: emptyDirectiveSet() };
  const fixed = (bucket: Bucket) => () => sets[bucket] ?? null;

  readInto(input.metaRobots, fixed('all'));
  readInto(input.metaGooglebot ?? '', fixed('googlebot'));
  readInto(input.metaBingbot ?? '', fixed('bingbot'));

  // A joined header is ambiguous: after `<ua>: x`, a later un-prefixed directive could belong to that
  // crawler or to everyone. We read it as belonging to the last prefix (the conservative choice).
  let bucket: Bucket | null = 'all';
  readInto(
    input.xRobotsTag,
    () => (bucket ? (sets[bucket] ?? null) : null),
    (name) => {
      bucket = name === ours ? 'all' : name === 'googlebot' || name === 'bingbot' ? name : null;
    },
  );

  for (const b of ['googlebot', 'bingbot'] as const) {
    const s = sets[b];
    if (s && JSON.stringify(s) !== JSON.stringify(emptyDirectiveSet())) out[b] = s;
  }
  return out;
}

/** The noindex/nofollow directives for the crawler whose robots.txt token is `token` (the `all` set). */
export function parseRobotsDirectives(metaRobots: string, xRobotsTag: string, token: string): RobotsDirectives {
  const { noindex, nofollow } = parseDirectives({ metaRobots, xRobotsTag, token }).all;
  return { noindex, nofollow };
}
