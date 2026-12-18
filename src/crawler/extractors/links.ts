import { resolveHttpUrl } from '../../utils.js';
import type { ExtractContext } from './index.js';

export interface ExtractedLink {
  url: string;
  type: 'hyperlink' | 'canonical';
  anchor: string;
  rel: string;
  nofollow: boolean;
  position: number;
}

/** Longest anchor (and rel) kept: crawled pages are untrusted, so stored text is bounded. */
const MAX_TEXT = 500;
/** Most links kept from one page (the rest are dropped, so neither stored nor queued). */
export const MAX_LINKS_PER_PAGE = 10_000;
/** Longest URL (and `<base href>`) kept; a longer one is ignored. */
export const MAX_LINK_URL_LENGTH = 8192;
const SKIPPED_SCHEMES = /^(?:javascript|mailto|tel|data):/i;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** What a page's relative URLs resolve against: its `<base href>` (resolved against the final URL), else the final URL. */
export function documentBase($: ExtractContext['$'], finalUrl: string): string {
  const baseHref = $('base[href]').first().attr('href');
  const resolvedBase = baseHref !== undefined && baseHref.length <= MAX_LINK_URL_LENGTH
    ? resolveHttpUrl(baseHref, finalUrl)
    : null;
  return resolvedBase && resolvedBase.length <= MAX_LINK_URL_LENGTH ? resolvedBase : finalUrl;
}

/**
 * Every `a[href]` and `link[rel~=canonical]` in document order. Hrefs resolve against `<base href>`
 * (itself resolved against the final URL), else the final URL; only http(s) URLs are kept, canonical,
 * without fragment or credentials. Bounded: at most MAX_LINKS_PER_PAGE links, none (and no base) longer
 * than MAX_LINK_URL_LENGTH.
 */
export function extractLinks({ $, finalUrl }: ExtractContext): ExtractedLink[] {
  const base = documentBase($, finalUrl);
  const out: ExtractedLink[] = [];
  const elements = $('a[href], link[rel~="canonical"][href]').toArray();
  for (const el of elements) {
    if (out.length >= MAX_LINKS_PER_PAGE) break;
    const node = $(el);
    const href = (node.attr('href') ?? '').trim();
    if (href.startsWith('#') || SKIPPED_SCHEMES.test(href) || href.length > MAX_LINK_URL_LENGTH) continue;
    const url = resolveHttpUrl(href, base);
    if (!url || url.length > MAX_LINK_URL_LENGTH) continue;
    const rel = (node.attr('rel') ?? '').slice(0, MAX_TEXT);
    const isCanonical = el.tagName.toLowerCase() === 'link';
    let anchor = '';
    if (!isCanonical) {
      anchor = collapse(node.text());
      if (!anchor) anchor = collapse(node.find('img[alt]').first().attr('alt') ?? '');
    }
    out.push({
      url,
      type: isCanonical ? 'canonical' : 'hyperlink',
      anchor: anchor.slice(0, MAX_TEXT),
      rel,
      nofollow: /\bnofollow\b/i.test(rel),
      position: out.length,
    });
  }
  return out;
}
