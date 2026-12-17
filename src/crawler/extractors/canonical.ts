import { resolveHttpUrl } from '../../utils.js';
import type { Extractor } from './index.js';

const MAX_LINK_HEADER = 8192;

/** The canonical URL from an HTTP `Link` header, resolved against `base`, or null. */
export function parseLinkHeaderCanonical(header: string | null, base: string): string | null {
  if (!header) return null;
  const text = header.slice(0, MAX_LINK_HEADER);
  // `<url>` followed by its `;`-separated params, up to the next `<`. Commas inside `<…>` don't split.
  // Scanned with indexOf so a header full of `<` stays linear.
  let pos = 0;
  while (true) {
    const open = text.indexOf('<', pos);
    if (open < 0) break;
    const close = text.indexOf('>', open + 1);
    if (close < 0) break;
    let next = text.indexOf('<', close + 1);
    if (next < 0) next = text.length;
    for (const param of text.slice(close + 1, next).split(';')) {
      const eq = param.indexOf('=');
      if (eq < 0 || param.slice(0, eq).trim().toLowerCase() !== 'rel') continue;
      const value = param.slice(eq + 1).trim().replace(/,$/, '').trim().replace(/^"|"$/g, '');
      if (value.toLowerCase().split(/\s+/).includes('canonical')) return resolveHttpUrl(text.slice(open + 1, close).trim(), base);
    }
    pos = next;
  }
  return null;
}

export const canonicalExtractor: Extractor<{
  canonical: string;
  canonicals: string[];
  canonicalHeader: string | null;
  canonicalOutsideHead: boolean;
}> = {
  id: 'canonical',
  extract: ({ $, response, finalUrl }) => {
    const links = $('link[href]')
      .toArray()
      .filter((el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'));
    const canonicals = links.map((el) => ($(el).attr('href') ?? '').trim());
    const canonicalHeader = parseLinkHeaderCanonical(response.headers.get('link'), finalUrl);
    return {
      canonicals,
      canonicalHeader,
      canonical: canonicals.find(Boolean) ?? canonicalHeader ?? '',
      canonicalOutsideHead: links.some((el) => $(el).closest('head').length === 0),
    };
  },
};
