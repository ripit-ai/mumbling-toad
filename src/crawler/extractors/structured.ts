import type { StructuredData } from '../types.js';
import type { Extractor } from './index.js';

const MAX_TYPES = 50;
const MAX_TYPE_CHARS = 100;
const MAX_ERRORS = 5;
const MAX_ERROR_CHARS = 200;
/** JSON-LD blocks over this many characters are counted and reported, not parsed. */
export const MAX_BLOCK_CHARS = 1_000_000;
/** How deep `@graph` (and arrays) are followed. */
const MAX_DEPTH = 4;

const isJsonLd = (type: string | undefined) => (type ?? '').split(';')[0]!.trim().toLowerCase() === 'application/ld+json';

/**
 * The `@type` values of a parsed JSON-LD value: its top-level object(s), arrays of objects and `@graph`
 * members (nested properties such as an author aren't followed).
 */
function collectTypes(value: unknown, out: string[], depth = 0): void {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const v of value) collectTypes(v, out, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  const type = obj['@type'];
  for (const t of Array.isArray(type) ? type : [type]) if (typeof t === 'string' && t.trim()) out.push(t.trim());
  if (obj['@graph'] !== undefined) collectTypes(obj['@graph'], out, depth + 1);
}

/** The last path segment (or fragment) of an itemtype URL: `https://schema.org/Recipe` → `Recipe`. */
function itemtypeName(url: string): string {
  const trimmed = url.replace(/[/#]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('#')) + 1);
}

/**
 * Structured data on the page: JSON-LD blocks (`script[type=application/ld+json]`, parameters and case
 * ignored) and Microdata items (`[itemscope][itemtype]`). Types are unique, in first-seen order, capped;
 * errors name the 1-based block.
 */
export const structuredExtractor: Extractor<{ structured: StructuredData }> = {
  id: 'structured',
  extract: ({ $ }) => {
    const types: string[] = [];
    const errors: string[] = [];
    const error = (msg: string) => {
      if (errors.length < MAX_ERRORS) errors.push(msg.slice(0, MAX_ERROR_CHARS));
    };
    let jsonLdBlocks = 0;
    for (const el of $('script[type]').toArray()) {
      if (!isJsonLd($(el).attr('type'))) continue;
      const n = ++jsonLdBlocks;
      const text = $(el).text();
      if (text.length > MAX_BLOCK_CHARS) {
        error(`block ${n}: over 1 MB`);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        error(`block ${n}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      const found: string[] = [];
      collectTypes(parsed, found);
      if (found.length === 0) error(`block ${n}: no @type`);
      types.push(...found);
    }
    const items = $('[itemscope][itemtype]').toArray();
    for (const el of items) {
      for (const url of ($(el).attr('itemtype') ?? '').split(/\s+/)) {
        const name = itemtypeName(url);
        if (name) types.push(name);
      }
    }
    const unique = [...new Set(types.map((t) => t.slice(0, MAX_TYPE_CHARS)))].slice(0, MAX_TYPES);
    return { structured: { types: unique, jsonLdBlocks, errors, microdata: items.length } };
  },
};
