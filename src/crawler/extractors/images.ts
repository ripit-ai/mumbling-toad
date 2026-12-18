import { resolveHttpUrl } from '../../utils.js';
import type { ImageInput } from '../../storage/images.js';
import type { ExtractContext } from './index.js';
import { documentBase, MAX_LINK_URL_LENGTH } from './links.js';

/** Most images kept from one page (the rest are neither stored nor fetched). */
export const MAX_IMAGES_PER_PAGE = 1_000;
/** Longest alt text kept: crawled pages are untrusted, so stored text is bounded. */
const MAX_ALT = 500;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Every `<img src>` in document order: its URL (resolved like links: against `<base href>`, else the final
 * URL; http(s) only, canonical, no fragment or credentials), its alt text (whitespace collapsed; null when
 * the element has no alt attribute) and whether it has `width` and `height` attributes. Bounded: at most
 * MAX_IMAGES_PER_PAGE images, no URL longer than MAX_LINK_URL_LENGTH, alt text cut at MAX_ALT characters.
 */
export function extractImages({ $, finalUrl }: ExtractContext): ImageInput[] {
  const base = documentBase($, finalUrl);
  const out: ImageInput[] = [];
  for (const el of $('img[src]').toArray()) {
    if (out.length >= MAX_IMAGES_PER_PAGE) break;
    const node = $(el);
    const src = (node.attr('src') ?? '').trim();
    if (src === '' || src.length > MAX_LINK_URL_LENGTH || /^data:/i.test(src)) continue;
    const url = resolveHttpUrl(src, base);
    if (!url || url.length > MAX_LINK_URL_LENGTH) continue;
    const alt = node.attr('alt');
    out.push({
      url,
      alt: alt === undefined ? null : collapse(alt).slice(0, MAX_ALT),
      hasWidth: node.attr('width') !== undefined,
      hasHeight: node.attr('height') !== undefined,
      position: out.length,
    });
  }
  return out;
}
