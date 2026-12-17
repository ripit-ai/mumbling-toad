import type { DirectiveSet, StoredDirectives } from './types.js';

/**
 * Robots directives (meta robots and X-Robots-Tag) that apply to this crawler.
 */

/** Directives that take a value after a colon, so `name: value` isn't a User-Agent prefix. */
const VALUE_DIRECTIVES = new Set(['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after']);

const BOOLEAN_KEYS = ['noindex', 'nofollow', 'noarchive', 'nosnippet', 'noimageindex', 'notranslate'] as const;
type BooleanKey = (typeof BOOLEAN_KEYS)[number];
const BOOLEAN_DIRECTIVES = new Set<string>(['none', ...BOOLEAN_KEYS]);
/** Valid directives that change nothing, but still end a value or a date. */
const NO_OP_DIRECTIVES = new Set(['index', 'follow', 'all']);
const IMAGE_PREVIEWS = new Set(['none', 'standard', 'large']);
/** Longest meta or header text we parse; anything beyond is ignored. */
const MAX_INPUT_LENGTH = 4096;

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

/**
 * Reads one comma-joined list of directives. Every comma part is split on whitespace and semicolons and
 * each recognised boolean token is applied wherever it appears. A `max-*:` directive takes the value
 * attached to it or the next token. `unavailable_after:` takes the following tokens, and following comma
 * parts, as raw date text until the next recognised directive, so a date containing commas is kept whole.
 *
 * `current` is the set that receives directives now (null drops them). `onPrefix`, when given, is called
 * for a leading `<ua>:` prefix of a comma part; it is omitted for meta tags, where prefixes mean nothing.
 * `touch` is told which set a recognised directive was read into.
 */
function readInto(
  text: string,
  current: () => DirectiveSet | null,
  touch: (set: DirectiveSet) => void,
  onPrefix?: (name: string) => void,
): void {
  let pending: 'maxSnippet' | 'maxImagePreview' | 'maxVideoPreview' | null = null;
  let date: { target: DirectiveSet; parts: string[] } | null = null;

  for (const raw of text.toLowerCase().slice(0, MAX_INPUT_LENGTH).split(',')) {
    let part = raw.trim();
    pending = null;
    // Only a leading `name:` can be a prefix. A date fragment such as `15:00:00` doesn't start with a
    // letter, and `https://` is a URL. Value and boolean directives take a colon but are not prefixes.
    const prefix = onPrefix ? /^([a-z][a-z0-9_-]*)\s*:(?!\/\/)/.exec(part) : null;
    if (prefix && !VALUE_DIRECTIVES.has(prefix[1]!) && !BOOLEAN_DIRECTIVES.has(prefix[1]!)) {
      onPrefix?.(prefix[1]!);
      part = part.slice(prefix[0].length);
      date = null;
    }
    const target = current();
    if (!target) continue;
    const dateTokens: string[] = [];
    const endDate = () => {
      if (date && dateTokens.length > 0) date.parts.push(dateTokens.splice(0).join(' '));
      if (date) target.unavailableAfter = date.parts.join(', ') || null;
    };

    for (const token of part.split(/[\s;]+/)) {
      if (token === '') continue;
      const value = /^(max-snippet|max-image-preview|max-video-preview|unavailable_after):(.*)$/.exec(token);
      if (BOOLEAN_DIRECTIVES.has(token) || NO_OP_DIRECTIVES.has(token) || value) {
        pending = null;
        if (value) {
          endDate();
          date = null;
          touch(target);
          const name = value[1]!;
          if (name === 'unavailable_after') date = { target, parts: [] };
          else pending = name === 'max-snippet' ? 'maxSnippet' : name === 'max-image-preview' ? 'maxImagePreview' : 'maxVideoPreview';
          if (value[2]) {
            // The value attached to the colon is the first token after it.
            if (date) dateTokens.push(value[2]);
            else readValue(target, pending!, value[2]);
            if (!date) pending = null;
          }
        } else {
          endDate();
          date = null;
          if (token === 'none') {
            target.none = target.noindex = target.nofollow = true;
            touch(target);
          } else if (BOOLEAN_DIRECTIVES.has(token)) {
            target[token as BooleanKey] = true;
            touch(target);
          }
        }
      } else if (pending) {
        readValue(target, pending, token);
        pending = null;
      } else if (date) {
        dateTokens.push(token);
      }
    }
    endDate();
  }
}

/** Stores a `max-*` value, ignoring anything invalid. */
function readValue(target: DirectiveSet, field: 'maxSnippet' | 'maxImagePreview' | 'maxVideoPreview', value: string): void {
  if (field === 'maxImagePreview') {
    if (IMAGE_PREVIEWS.has(value)) target.maxImagePreview = value;
  } else if (/^-?\d+$/.test(value)) {
    target[field] = Number(value);
  }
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
  // Bot sets are filled as we go and only attached to the result if a directive was read into them.
  const sets: Record<Bucket, DirectiveSet> = { all: out.all, googlebot: emptyDirectiveSet(), bingbot: emptyDirectiveSet() };
  const touched = new Set<DirectiveSet>();
  const touch = (set: DirectiveSet) => touched.add(set);

  readInto(input.metaRobots, () => sets.all, touch);
  readInto(input.metaGooglebot ?? '', () => sets.googlebot, touch);
  readInto(input.metaBingbot ?? '', () => sets.bingbot, touch);

  // A joined header is ambiguous: after `<ua>: x`, a later un-prefixed directive could belong to that
  // crawler or to everyone. We read it as belonging to the last prefix (the conservative choice).
  let bucket: Bucket | null = 'all';
  readInto(
    input.xRobotsTag,
    () => (bucket ? sets[bucket] : null),
    touch,
    (name) => {
      bucket = name === ours ? 'all' : name === 'googlebot' || name === 'bingbot' ? name : null;
    },
  );

  if (touched.has(sets.googlebot)) out.googlebot = sets.googlebot;
  if (touched.has(sets.bingbot)) out.bingbot = sets.bingbot;
  return out;
}

/** The noindex/nofollow directives for the crawler whose robots.txt token is `token` (the `all` set). */
export function parseRobotsDirectives(metaRobots: string, xRobotsTag: string, token: string): RobotsDirectives {
  const { noindex, nofollow } = parseDirectives({ metaRobots, xRobotsTag, token }).all;
  return { noindex, nofollow };
}
