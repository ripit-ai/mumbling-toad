import { resolveHttpUrl } from '../../utils.js';
import type { Extractor } from './index.js';

/** Longest refresh `content` value looked at: longer values are cut (bounded work on hostile pages). */
const MAX_CONTENT_LENGTH = 4096;

/** The url part of a refresh `content` value (`N; url=...`, quotes optional), or null when it has none. */
export function parseRefreshContent(content: string): string | null {
  // One unambiguous quantifier per run of whitespace, so matching is linear on any input.
  const match = /^(?:[\d.]+\s*)?[;,]\s*(?:url\s*=\s*)?(.*)$/is.exec(content.slice(0, MAX_CONTENT_LENGTH).trimStart());
  if (!match) return null;
  let target = match[1]!.trim();
  const quoted = /^(['"])(.*?)\1?$/s.exec(target);
  if (quoted) target = quoted[2]!.trim();
  return target || null;
}

export const metaRefreshExtractor: Extractor<{ metaRefreshUrl: string | null }> = {
  id: 'meta-refresh',
  extract: ({ $, finalUrl }) => {
    const tag = $('meta[http-equiv]').filter((_, el) => ($(el).attr('http-equiv') ?? '').trim().toLowerCase() === 'refresh').first();
    const target = parseRefreshContent(tag.attr('content') ?? '');
    return { metaRefreshUrl: target ? resolveHttpUrl(target, finalUrl) : null };
  },
};
