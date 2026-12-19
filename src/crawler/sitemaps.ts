/**
 * XML sitemap discovery: the start host's robots.txt `Sitemap:` lines (else /sitemap.xml), sitemap indexes
 * followed, every sitemap fetched once. Sitemaps are untrusted input, so everything is bounded: sitemap
 * files, URLs recorded, bytes and URLs per sitemap. Fetching is injected (the engine passes a scope-checked,
 * size-capped fetch), so nothing here contacts a host on its own.
 */
import type { SitemapRecord } from '../storage/sitemaps.js';
import { canonicalizeUrl, resolveHttpUrl } from '../utils.js';
import type { CappedFetch } from './http-client.js';
import type { FetchStatus } from './types.js';

export interface SitemapLimits {
  /** Sitemap files recorded per crawl (indexes included). */
  maxSitemaps: number;
  /** Sitemap URLs recorded per crawl. */
  maxUrls: number;
  /** Bytes read per sitemap, decompressed (the protocol's limit is 50 MB). */
  maxBytes: number;
  /** URLs read per sitemap (the protocol's limit is 50,000). */
  maxUrlsPerSitemap: number;
}

export const DEFAULT_SITEMAP_LIMITS: SitemapLimits = {
  maxSitemaps: 1_000,
  maxUrls: 1_000_000,
  maxBytes: 52_428_800,
  maxUrlsPerSitemap: 50_000,
};

/** URLs handed to onUrls at a time. */
const URL_BATCH = 1_000;

/** The `Sitemap:` lines of a robots.txt, any case, http(s) only, in order, once each. */
export function robotsSitemaps(robotsTxt: string): string[] {
  const out = new Set<string>();
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = /^\s*sitemap\s*:\s*(\S+)/i.exec(line);
    if (!m) continue;
    const url = resolveHttpUrl(m[1]!, 'http://invalid/');
    if (url && /^https?:\/\//i.test(m[1]!)) out.add(url);
  }
  return [...out];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Text content of a `<loc>`: CDATA unwrapped, XML entities decoded, trimmed. */
function locText(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  const text = cdata ? cdata[1]! : raw.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
  return text.trim();
}

/**
 * What a sitemap document lists: a `urlset` (page URLs), a `sitemapindex` (sitemap URLs), a plain-text
 * sitemap (one URL per line) or neither (`invalid`, e.g. an HTML page). At most `maxLocs` locs are read;
 * `overLimit` says there were more. A truncated document keeps the locs it completes.
 */
export function readSitemapXml(body: string, maxLocs: number): { kind: 'urlset' | 'index' | 'text' | 'invalid'; locs: string[]; overLimit: boolean } {
  const head = body.slice(0, 4096);
  const xmlKind = /<(?:[\w-]+:)?sitemapindex[\s>]/i.test(head) ? 'index' : /<(?:[\w-]+:)?urlset[\s>]/i.test(head) ? 'urlset' : null;
  const locs: string[] = [];
  if (xmlKind) {
    // Open and close tags are found separately, each scan resuming where the last ended: a single lazy
    // regex rescans to the end of the body for every unclosed <loc>, quadratic on hostile input.
    const open = /<(?:[\w-]+:)?loc\s*>/gi;
    const close = /<\/(?:[\w-]+:)?loc\s*>/gi;
    for (let o = open.exec(body); o; o = open.exec(body)) {
      close.lastIndex = open.lastIndex;
      const c = close.exec(body);
      if (!c) break; // no complete <loc> follows
      if (locs.length >= maxLocs) return { kind: xmlKind, locs, overLimit: true };
      locs.push(locText(body.slice(open.lastIndex, c.index)));
      open.lastIndex = close.lastIndex;
    }
    return { kind: xmlKind, locs, overLimit: false };
  }
  if (head.trimStart().startsWith('<')) return { kind: 'invalid', locs, overLimit: false };
  for (const line of body.split(/\r?\n/)) {
    const url = line.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) continue;
    if (locs.length >= maxLocs) return { kind: 'text', locs, overLimit: true };
    locs.push(url);
  }
  return { kind: locs.length > 0 ? 'text' : 'invalid', locs, overLimit: false };
}

/** The fetch status of a sitemap response. */
function statusOf(f: CappedFetch): FetchStatus {
  if (f.status === null) return 'network-error';
  if (f.status >= 300 && f.status < 400) return 'redirect';
  if (f.status >= 400) return 'http-error';
  return 'non-html';
}

/**
 * Find and read the start host's sitemaps: `onSitemap` gets one record per sitemap (in scope or not, fetched
 * or not), `onUrls` the page URLs each lists (canonical, http(s), in batches). Stops early when `signal`
 * aborts or a limit is reached. Resolves with the sitemaps recorded and the URLs handed over.
 */
export async function discoverSitemaps(input: {
  startUrl: string;
  fetch: (url: string) => Promise<CappedFetch>;
  inScope: (url: string) => boolean;
  onSitemap: (r: SitemapRecord) => void;
  onUrls: (sitemapUrl: string, urls: string[]) => void | Promise<void>;
  signal: AbortSignal;
  limits?: Partial<SitemapLimits>;
  /** Read these sitemaps (and the sitemaps they list) instead of looking in robots.txt and /sitemap.xml. */
  roots?: readonly string[];
}): Promise<{ sitemaps: number; urls: number }> {
  const limits = { ...DEFAULT_SITEMAP_LIMITS, ...input.limits };
  const { signal } = input;
  const origin = new URL(input.startUrl).origin;
  let sitemaps = 0;
  let urls = 0;
  if (signal.aborted) return { sitemaps, urls };

  let listed: string[];
  if (input.roots) {
    listed = [...input.roots];
  } else {
    const robots = await input.fetch(`${origin}/robots.txt`);
    listed = robots.status !== null && robots.status >= 200 && robots.status < 300 ? robotsSitemaps(robots.body) : [];
  }
  // Only a guess when robots.txt names none: a missing /sitemap.xml is no finding.
  const guessed = listed.length === 0 && !input.roots;
  const queue: { url: string; parent: string | null }[] = (guessed ? [`${origin}/sitemap.xml`] : listed).map((url) => ({ url, parent: null }));
  const seen = new Set(queue.map((q) => canonicalizeUrl(q.url)));

  const record = (r: Omit<SitemapRecord, 'fetchedAt'>) => {
    sitemaps++;
    input.onSitemap({ ...r, fetchedAt: Date.now() });
  };

  while (queue.length > 0 && sitemaps < limits.maxSitemaps && urls < limits.maxUrls && !signal.aborted) {
    const { url, parent } = queue.shift()!;
    const base = { url, parentUrl: parent, urlCount: 0, isIndex: false, overLimit: false };
    if (!input.inScope(url)) {
      record({ ...base, statusCode: null, fetchStatus: 'network-error', errorMessage: 'outside the crawl scope', sizeBytes: null });
      continue;
    }
    const f = await input.fetch(url);
    if (guessed && parent === null && (f.status === 404 || f.status === 410)) continue;
    const fetched = { ...base, statusCode: f.status, fetchStatus: statusOf(f), sizeBytes: f.status === null ? null : f.sizeBytes };
    if (f.error !== null || f.status === null || f.status >= 300) {
      record({ ...fetched, errorMessage: f.error });
      continue;
    }
    const doc = readSitemapXml(f.body, limits.maxUrlsPerSitemap);
    if (doc.kind === 'invalid') {
      record({ ...fetched, errorMessage: 'not an XML sitemap', overLimit: f.overLimit });
      continue;
    }
    if (doc.kind === 'index') {
      record({ ...fetched, isIndex: true, errorMessage: null, overLimit: f.overLimit || doc.overLimit });
      // At most maxSitemaps are ever seen (each gets at most one record), so nested indexes can't grow
      // the queue past what may be fetched.
      for (const loc of doc.locs) {
        if (seen.size >= limits.maxSitemaps) break;
        const child = resolveHttpUrl(loc, url);
        if (child === null) continue;
        const key = canonicalizeUrl(child);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ url: child, parent: url });
      }
      continue;
    }
    const resolved = doc.locs.map((l) => resolveHttpUrl(l, url)).filter((u): u is string => u !== null);
    const room = limits.maxUrls - urls;
    const kept = resolved.slice(0, room);
    const full = kept.length < resolved.length;
    record({
      ...fetched,
      urlCount: kept.length,
      errorMessage: full ? 'sitemap URL limit reached' : null,
      overLimit: f.overLimit || doc.overLimit,
    });
    for (let i = 0; i < kept.length; i += URL_BATCH) await input.onUrls(url, kept.slice(i, i + URL_BATCH));
    urls += kept.length;
  }
  return { sitemaps, urls };
}
