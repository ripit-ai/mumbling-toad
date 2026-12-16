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
const SKIPPED_SCHEMES = /^(?:javascript|mailto|tel|data):/i;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Every `a[href]` and `link[rel~=canonical]` in document order. Hrefs resolve against `<base href>`
 * (itself resolved against the final URL), else the final URL; only http(s) URLs are kept, canonical,
 * without fragment or credentials.
 */
export function extractLinks({ $, finalUrl }: ExtractContext): ExtractedLink[] {
  const baseHref = $('base[href]').first().attr('href');
  const base = (baseHref !== undefined && resolveHttpUrl(baseHref, finalUrl)) || finalUrl;
  const out: ExtractedLink[] = [];
  $('a[href], link[rel~="canonical"][href]').each((_, el) => {
    const node = $(el);
    const href = (node.attr('href') ?? '').trim();
    if (href.startsWith('#') || SKIPPED_SCHEMES.test(href)) return;
    const url = resolveHttpUrl(href, base);
    if (!url) return;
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
  });
  return out;
}
