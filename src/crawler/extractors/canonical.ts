import { resolveHttpUrl } from '../../utils.js';
import type { Extractor } from './index.js';

/** The canonical URL from an HTTP `Link` header, resolved against `base`, or null. */
export function parseLinkHeaderCanonical(header: string | null, base: string): string | null {
  if (!header) return null;
  // `<url>` followed by its `;`-separated params, up to the next `<`. Commas inside `<…>` don't split.
  for (const entry of header.matchAll(/<([^>]*)>([^<]*)/g)) {
    for (const param of (entry[2] ?? '').split(';')) {
      const eq = param.indexOf('=');
      if (eq < 0 || param.slice(0, eq).trim().toLowerCase() !== 'rel') continue;
      const value = param.slice(eq + 1).trim().replace(/,$/, '').trim().replace(/^"|"$/g, '');
      if (value.toLowerCase().split(/\s+/).includes('canonical')) return resolveHttpUrl((entry[1] ?? '').trim(), base);
    }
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
      canonical: canonicals[0] ?? canonicalHeader ?? '',
      canonicalOutsideHead: links.some((el) => $(el).closest('head').length === 0),
    };
  },
};
