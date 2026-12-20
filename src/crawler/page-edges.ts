/** The link edges stored for a page. */
import type { LinkInput } from '../storage/links.js';
import type { ExtractedLink } from './extractors/links.js';
import { isInternal, type Scope } from './scope.js';
import type { HreflangEntry } from './types.js';

/** Where an HTML page sends its visitors on: a meta refresh, or a navigation its script attempted. */
export interface PageRedirect {
  url: string;
  type: 'meta-refresh' | 'javascript';
}

/** The one edge of a redirect or meta refresh row, to its target. */
export function redirectEdge(
  target: string,
  type: 'redirect' | 'meta-refresh' | 'javascript-redirect',
  position: number,
  scope: Scope,
): LinkInput {
  return { toUrl: target, type, anchor: '', rel: '', nofollow: false, isInternal: isInternal(target, scope), position };
}

/** An HTML page's edges: its links, then the canonical header, hreflang alternates and redirect. */
export function htmlPageEdges(input: {
  links: readonly ExtractedLink[];
  canonicalHeader: string | null;
  hreflang: readonly HreflangEntry[] | null;
  redirect: PageRedirect | null;
  scope: Scope;
}): LinkInput[] {
  const { links, canonicalHeader, hreflang, redirect, scope } = input;
  const edges: LinkInput[] = links.map(({ url: toUrl, ...l }) => ({ ...l, toUrl, isInternal: isInternal(toUrl, scope) }));
  if (canonicalHeader && !edges.some((e) => e.type === 'canonical' && e.toUrl === canonicalHeader)) {
    edges.push({
      toUrl: canonicalHeader, type: 'canonical', anchor: '', rel: 'canonical', nofollow: false,
      isInternal: isInternal(canonicalHeader, scope), position: edges.length,
    });
  }
  // Hreflang alternates are edges too (code as anchor, html/header as rel): the analysis joins on them.
  for (const h of hreflang ?? []) {
    edges.push({ toUrl: h.url, type: 'hreflang', anchor: h.code, rel: h.source, nofollow: false, isInternal: isInternal(h.url, scope), position: edges.length });
  }
  if (redirect) {
    edges.push(redirectEdge(redirect.url, redirect.type === 'javascript' ? 'javascript-redirect' : 'meta-refresh', edges.length, scope));
  }
  return edges;
}
