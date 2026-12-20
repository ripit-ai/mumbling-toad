import { getDomain } from 'tldts';
import type { CrawlOptions, CrawlScope } from './types.js';

/**
 * What a crawl may follow: the hosts treated as internal (see isInternal), and the include/exclude URL
 * patterns. Every request the crawler makes is to an internal host.
 */
export interface Scope {
  mode: CrawlScope;
  /** The start URL's host, normalized (normalizeHost). */
  startHost: string;
  /** The start host's registered domain, or null when it has none (an IP literal, `localhost`, a single label). */
  startDomain: string | null;
  /** Extra internal hosts, normalized: a host older versions adopted from the start URL's redirect chain. */
  hosts: Set<string>;
  include: RegExp[];
  exclude: RegExp[];
}

/** Longest include/exclude regex source accepted (patterns live in a shared database: ReDoS hygiene). */
export const MAX_PATTERN_LENGTH = 500;
/** Most include (or exclude) patterns one crawl keeps. */
export const MAX_PATTERNS = 50;
/**
 * Longest URL the patterns are run on. A longer URL never reaches a regex: it fails a non-empty include
 * list and counts as excluded when there is any exclude pattern.
 */
export const MAX_PATTERN_URL_LENGTH = 2048;

/** null when `src` is a valid regex source within MAX_PATTERN_LENGTH, else why it is refused. */
export function validatePattern(src: string): string | null {
  if (src.length > MAX_PATTERN_LENGTH) return `Pattern is longer than ${MAX_PATTERN_LENGTH} characters`;
  try {
    new RegExp(src, 'i');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Compile regex sources case-insensitively. The editor never stores a refused source, but a shared
 * database might hold one: invalid or over-long sources, and those past MAX_PATTERNS, are skipped with a
 * warning.
 */
export function compilePatterns(srcs: readonly string[], warn: (message: string) => void = () => {}): RegExp[] {
  const out: RegExp[] = [];
  for (const src of srcs.slice(0, MAX_PATTERNS)) {
    const error = validatePattern(src);
    if (error) {
      warn(`Ignoring stored pattern ${JSON.stringify(src.slice(0, 80))}: ${error}`);
      continue;
    }
    out.push(new RegExp(src, 'i'));
  }
  if (srcs.length > MAX_PATTERNS) {
    warn(`Ignoring ${srcs.length - MAX_PATTERNS} stored patterns: at most ${MAX_PATTERNS} patterns are used`);
  }
  return out;
}

/**
 * `scopeHost` is a session's stored legacy adopted host (null for every new crawl); it stays internal so an
 * older session resumes as it was crawled.
 */
export function createScope(
  startUrl: string,
  options: CrawlOptions,
  scopeHost: string | null,
  warn?: (message: string) => void,
  /** More internal hosts (a list crawl's listed hosts). */
  extraHosts: Iterable<string> = [],
): Scope {
  const startHost = normalizeHost(new URL(startUrl).hostname);
  const hosts = new Set<string>();
  if (scopeHost) hosts.add(normalizeHost(scopeHost));
  for (const h of extraHosts) hosts.add(normalizeHost(h));
  return {
    mode: options.crawlScope === 'domain' ? 'domain' : 'subdomain',
    startHost,
    startDomain: registeredDomain(startHost),
    hosts,
    include: compilePatterns(options.include ?? [], warn),
    exclude: compilePatterns(options.exclude ?? [], warn),
  };
}

/** Lowercase, without IPv6 brackets or trailing dots (`Example.com.` is `example.com`). */
export function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/**
 * The host's registered domain from the public suffix list, private entries included (so `alice.github.io`
 * and `bob.github.io` are different domains); null for IP literals and hosts without one.
 */
function registeredDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true }) || null;
}

/** The host with `www.` added or removed. */
export function wwwTwin(host: string): string {
  return host.startsWith('www.') ? host.slice(4) : `www.${host}`;
}

/**
 * True when the URL's host is in scope: the start host or its www twin, or (domain mode, when the start
 * host has a registered domain) any host under that domain, or a stored legacy host. Ports are ignored.
 */
export function isInternal(url: string, scope: Scope): boolean {
  let host: string;
  try {
    host = normalizeHost(new URL(url).hostname);
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === scope.startHost || host === wwwTwin(scope.startHost) || scope.hosts.has(host)) return true;
  return scope.mode === 'domain' && scope.startDomain !== null && registeredDomain(host) === scope.startDomain;
}

/**
 * True when the URL matches an include pattern (or there are none) and no exclude pattern. A URL longer
 * than MAX_PATTERN_URL_LENGTH is not tested: it passes only when there are no patterns at all.
 */
export function passesPatterns(url: string, scope: Scope): boolean {
  if (url.length > MAX_PATTERN_URL_LENGTH) return scope.include.length === 0 && scope.exclude.length === 0;
  if (scope.include.length > 0 && !scope.include.some((re) => re.test(url))) return false;
  return !isExcluded(url, scope);
}

/** True when the URL matches an exclude pattern (a URL too long to test counts as excluded if any exist). */
function isExcluded(url: string, scope: Scope): boolean {
  if (scope.exclude.length === 0) return false;
  if (url.length > MAX_PATTERN_URL_LENGTH) return true;
  return scope.exclude.some((re) => re.test(url));
}

/**
 * What to do with a redirect or meta refresh target (an http(s) URL):
 * - `follow`: in scope (internal host, passes the patterns); queue it. In the start URL's chain only
 *   exclude patterns apply: include patterns never apply to the start URL (or where it redirects).
 * - `skip`: out of scope; record it on the row only. The crawl never moves to another host.
 */
export function redirectFollow(target: string, scope: Scope, chain: { startChain: boolean }): 'follow' | 'skip' {
  if (chain.startChain ? isExcluded(target, scope) : !passesPatterns(target, scope)) return 'skip';
  return isInternal(target, scope) ? 'follow' : 'skip';
}
