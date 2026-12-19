import { resolveHttpUrl } from '../../utils.js';
import { ISO_3166_1, ISO_639_1 } from '../iso-codes.js';
import type { HreflangEntry } from '../types.js';
import { documentBase } from './links.js';
import type { Extractor } from './index.js';

/** Entries kept per page, and each code's length cap. */
export const MAX_HREFLANG_ENTRIES = 500;
const MAX_CODE = 35;
const MAX_LINK_HEADER = 16_384;

/**
 * `x-default`, or an ISO 639-1 language, optionally a 4-letter script, optionally an ISO 3166-1 alpha-2
 * region, joined by `-`; case-insensitive (`en`, `en-GB`, `zh-Hant-TW`).
 */
export function validHreflangCode(code: string): boolean {
  if (code.toLowerCase() === 'x-default') return true;
  const parts = code.split('-');
  if (parts.length > 3 || !ISO_639_1.has(parts[0]!.toLowerCase())) return false;
  let i = 1;
  if (parts.length > i && /^[a-z]{4}$/i.test(parts[i]!)) i++;
  if (parts.length > i && ISO_3166_1.has(parts[i]!.toUpperCase())) i++;
  return i === parts.length;
}

/** Each `<url>; param=value; …` entry of an HTTP `Link` header, params lower-cased by name, quotes removed. */
export function parseLinkHeaderEntries(header: string | null): { url: string; params: Map<string, string> }[] {
  if (!header) return [];
  const text = header.slice(0, MAX_LINK_HEADER);
  const out: { url: string; params: Map<string, string> }[] = [];
  // Scanned with indexOf so a header full of `<` stays linear; commas inside `<…>` don't split.
  let pos = 0;
  while (true) {
    const open = text.indexOf('<', pos);
    if (open < 0) break;
    const close = text.indexOf('>', open + 1);
    if (close < 0) break;
    let next = text.indexOf('<', close + 1);
    if (next < 0) next = text.length;
    const params = new Map<string, string>();
    for (const param of text.slice(close + 1, next).split(';')) {
      const eq = param.indexOf('=');
      if (eq < 0) continue;
      params.set(param.slice(0, eq).trim().toLowerCase(), param.slice(eq + 1).trim().replace(/,$/, '').trim().replace(/^"|"$/g, ''));
    }
    out.push({ url: text.slice(open + 1, close).trim(), params });
    pos = next;
  }
  return out;
}

const isAlternate = (rel: string | undefined) => (rel ?? '').toLowerCase().split(/\s+/).includes('alternate');

/**
 * The page's hreflang alternates: `link[rel~=alternate][hreflang][href]` in the HTML, then `rel=alternate`
 * entries with `hreflang` in the `Link` header. URLs resolve (HTML against the document base, the header
 * against the final URL) to canonical http(s) URLs; others are dropped. At most MAX_HREFLANG_ENTRIES.
 */
export const hreflangExtractor: Extractor<{ hreflang: HreflangEntry[] }> = {
  id: 'hreflang',
  extract: ({ $, response, finalUrl }) => {
    const out: HreflangEntry[] = [];
    const push = (code: string, raw: string, base: string, source: HreflangEntry['source']) => {
      if (out.length >= MAX_HREFLANG_ENTRIES) return;
      const url = resolveHttpUrl(raw.trim(), base);
      if (url) out.push({ code: code.trim().slice(0, MAX_CODE), url, source });
    };
    const elements = $('link[hreflang][href]').toArray().filter((el) => isAlternate($(el).attr('rel')));
    if (elements.length > 0) {
      const base = documentBase($, finalUrl);
      for (const el of elements) push($(el).attr('hreflang') ?? '', $(el).attr('href') ?? '', base, 'html');
    }
    for (const { url, params } of parseLinkHeaderEntries(response.headers.get('link'))) {
      const code = params.get('hreflang');
      if (code !== undefined && isAlternate(params.get('rel'))) push(code, url, finalUrl, 'header');
    }
    return { hreflang: out };
  },
};
