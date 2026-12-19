import type { SocialTags } from '../types.js';
import { documentBase } from './links.js';
import type { Extractor } from './index.js';

/** Longest tag value kept: crawled pages are untrusted, so stored text is bounded. */
const MAX_VALUE = 500;

const TAGS: readonly (readonly [key: keyof SocialTags, name: string, isUrl: boolean])[] = [
  ['ogTitle', 'og:title', false],
  ['ogDescription', 'og:description', false],
  ['ogImage', 'og:image', true],
  ['ogUrl', 'og:url', true],
  ['ogType', 'og:type', false],
  ['twitterCard', 'twitter:card', false],
  ['twitterTitle', 'twitter:title', false],
  ['twitterDescription', 'twitter:description', false],
  ['twitterImage', 'twitter:image', true],
];

/** `raw` resolved against `base` when that gives an http(s) URL (fragment kept: it is reported as written), else `raw`. */
function absolute(raw: string, base: string): string {
  try {
    const url = new URL(raw, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : raw;
  } catch {
    return raw;
  }
}

/**
 * Open Graph and X (Twitter) Card tags: the first `meta[property|name]` of each, trimmed, at most MAX_VALUE
 * characters ('' when absent). Image and URL values resolve against the document base (kept as written when
 * they don't resolve to http(s)).
 */
export const socialExtractor: Extractor<{ social: SocialTags }> = {
  id: 'social',
  extract: ({ $, finalUrl }) => {
    const found = new Map<string, string>();
    for (const el of $('meta[property], meta[name]').toArray()) {
      const node = $(el);
      const name = (node.attr('property') ?? node.attr('name') ?? '').trim().toLowerCase();
      if (!name.startsWith('og:') && !name.startsWith('twitter:')) continue;
      if (!found.has(name)) found.set(name, (node.attr('content') ?? '').trim());
    }
    let base: string | null = null;
    const social = {} as SocialTags;
    for (const [key, name, isUrl] of TAGS) {
      let value = found.get(name) ?? '';
      if (isUrl && value) value = absolute(value, (base ??= documentBase($, finalUrl)));
      social[key] = value.slice(0, MAX_VALUE);
    }
    return { social };
  },
};
