import type { CrawlOptions } from './types.js';

/** What a crawl may follow: the hosts treated as internal, and the include/exclude URL patterns. */
export interface Scope {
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

export function createScope(
  startUrl: string,
  options: CrawlOptions,
  scopeHost: string | null,
  warn?: (message: string) => void,
): Scope {
  const hosts = new Set<string>([new URL(startUrl).hostname.toLowerCase()]);
  if (scopeHost) hosts.add(scopeHost.toLowerCase());
  return {
    hosts,
    include: compilePatterns(options.include ?? [], warn),
    exclude: compilePatterns(options.exclude ?? [], warn),
  };
}

/** True when the URL's host is one of the scope's hosts. */
export function isInternal(url: string, scope: Scope): boolean {
  try {
    return scope.hosts.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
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

export function addScopeHost(scope: Scope, host: string): void {
  scope.hosts.add(host.toLowerCase());
}

/** The 8 hextets of an IPv6 literal (no brackets), or null. Handles `::` and a trailing dotted IPv4. */
function ipv6Hextets(addr: string): number[] | null {
  let s = addr;
  const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const o = v4[2]!.split('.').map(Number);
    s = `${v4[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(':').map((h) => parseInt(h, 16)) : []);
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const out = [...head, ...Array<number>(Math.max(0, fill)).fill(0), ...tail];
  return out.length === 8 && out.every((h) => Number.isInteger(h) && h >= 0 && h <= 0xffff) ? out : null;
}

function isPrivateIpv4(addr: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * True for hosts that name this machine or a private network: `localhost` (and `*.localhost`), IPv4
 * loopback, RFC 1918, link-local, CGNAT (100.64/10) and 0/8, and IPv6 loopback/unspecified, unique-local (fc00::/7),
 * link-local (fe80::/10) and IPv4-mapped forms of those. Trailing dots are ignored (`localhost.` is
 * `localhost`). Names are not resolved.
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (isPrivateIpv4(h)) return true;
  if (!h.includes(':')) return false;
  const x = ipv6Hextets(h);
  if (!x) return false;
  if (x.slice(0, 7).every((v) => v === 0) && x[7]! <= 1) return true; // :: and ::1
  if ((x[0]! & 0xfe00) === 0xfc00 || (x[0]! & 0xffc0) === 0xfe80) return true;
  if (x.slice(0, 5).every((v) => v === 0) && x[5] === 0xffff) {
    return isPrivateIpv4(`${x[6]! >> 8}.${x[6]! & 0xff}.${x[7]! >> 8}.${x[7]! & 0xff}`);
  }
  return false;
}

/**
 * What to do with a redirect or meta refresh target (an http(s) URL):
 * - `follow`: in scope (internal host, passes the patterns); queue it. In the start URL's chain only
 *   exclude patterns apply: include patterns never apply to the start URL (or where it redirects).
 * - `adopt`: the start URL's redirect chain moves to a new host; add the host to the scope, then queue it.
 *   Never a private/loopback host unless the start URL host is one too (local and staging crawls).
 * - `skip`: record it on the row only.
 */
export function redirectFollow(
  target: string,
  scope: Scope,
  chain: { startChain: boolean; startHost: string },
): 'follow' | 'adopt' | 'skip' {
  if (chain.startChain ? isExcluded(target, scope) : !passesPatterns(target, scope)) return 'skip';
  if (isInternal(target, scope)) return 'follow';
  if (!chain.startChain) return 'skip';
  let host: string;
  try {
    host = new URL(target).hostname;
  } catch {
    return 'skip';
  }
  if (!host || (isPrivateHost(host) && !isPrivateHost(chain.startHost))) return 'skip';
  return 'adopt';
}
