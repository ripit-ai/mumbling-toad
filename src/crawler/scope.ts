import type { CrawlOptions } from './types.js';

/** What a crawl may follow: the hosts treated as internal, and the include/exclude URL patterns. */
export interface Scope {
  hosts: Set<string>;
  include: RegExp[];
  exclude: RegExp[];
}

/** null when `src` is a valid regex source, else the RegExp error message. */
export function validatePattern(src: string): string | null {
  try {
    new RegExp(src, 'i');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Compile regex sources case-insensitively. Invalid sources are skipped (the editor never stores them). */
export function compilePatterns(srcs: readonly string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const src of srcs) {
    try {
      out.push(new RegExp(src, 'i'));
    } catch {
      // skipped
    }
  }
  return out;
}

export function createScope(startUrl: string, options: CrawlOptions, scopeHost: string | null): Scope {
  const hosts = new Set<string>([new URL(startUrl).hostname.toLowerCase()]);
  if (scopeHost) hosts.add(scopeHost.toLowerCase());
  return { hosts, include: compilePatterns(options.include ?? []), exclude: compilePatterns(options.exclude ?? []) };
}

/** True when the URL's host is one of the scope's hosts. */
export function isInternal(url: string, scope: Scope): boolean {
  try {
    return scope.hosts.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** True when the URL matches an include pattern (or there are none) and no exclude pattern. */
export function passesPatterns(url: string, scope: Scope): boolean {
  if (scope.include.length > 0 && !scope.include.some((re) => re.test(url))) return false;
  return !scope.exclude.some((re) => re.test(url));
}

export function addScopeHost(scope: Scope, host: string): void {
  scope.hosts.add(host.toLowerCase());
}
