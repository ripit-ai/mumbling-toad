import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { vi } from 'vitest';
import {
  compilePatterns, createScope, isInternal, MAX_PATTERN_LENGTH, MAX_PATTERN_URL_LENGTH,
  MAX_PATTERNS, passesPatterns, redirectFollow, validatePattern,
} from './scope.js';
import type { CrawlScope } from './types.js';

const scopeWith = (include: string[], exclude: string[] = [], scopeHost: string | null = null) =>
  createScope('https://example.com/', { ...DEFAULT_CRAWL_OPTIONS, include, exclude }, scopeHost);
const scopeFor = (start: string, crawlScope: CrawlScope, scopeHost: string | null = null) =>
  createScope(start, { ...DEFAULT_CRAWL_OPTIONS, crawlScope }, scopeHost);

describe('validatePattern', () => {
  it('returns an error message for an invalid regex and null for a valid one', () => {
    expect(validatePattern('(')).toEqual(expect.any(String));
    expect(validatePattern('/blog/')).toBeNull();
  });
  it('refuses a pattern longer than MAX_PATTERN_LENGTH (500) with a clear message', () => {
    expect(MAX_PATTERN_LENGTH).toBe(500);
    expect(validatePattern('a'.repeat(500))).toBeNull();
    expect(validatePattern('a'.repeat(501))).toMatch(/500 characters/);
  });
});

describe('compilePatterns', () => {
  it('compiles case-insensitively and skips invalid sources', () => {
    const res = compilePatterns(['/blog/', '(']);
    expect(res).toHaveLength(1);
    expect(res[0]!.flags).toBe('i');
  });
  it('skips over-long stored sources and sources past MAX_PATTERNS (50), warning about each', () => {
    expect(MAX_PATTERNS).toBe(50);
    const warn = vi.fn();
    expect(compilePatterns(['a'.repeat(501), '/ok/'], warn)).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/500 characters/);

    const warn2 = vi.fn();
    const many = Array.from({ length: 52 }, (_, i) => `/p${i}/`);
    expect(compilePatterns(many, warn2)).toHaveLength(50);
    expect(warn2).toHaveBeenCalledTimes(1);
    expect(warn2.mock.calls[0]![0]).toMatch(/50 patterns/);
  });
  it('warns about an invalid stored source instead of skipping it silently', () => {
    const warn = vi.fn();
    expect(compilePatterns(['('], warn)).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('passesPatterns', () => {
  it('include: any match passes, no match fails; empty include passes everything', () => {
    const s = scopeWith(['/blog/']);
    expect(passesPatterns('https://example.com/blog/x', s)).toBe(true);
    expect(passesPatterns('https://example.com/shop', s)).toBe(false);
    expect(passesPatterns('https://example.com/shop', scopeWith([]))).toBe(true);
  });
  it('exclude wins over include', () => {
    const s = scopeWith(['/blog/'], ['\\?page=']);
    expect(passesPatterns('https://example.com/blog/x?page=2', s)).toBe(false);
    expect(passesPatterns('https://example.com/blog/x', s)).toBe(true);
  });
  it('is case-insensitive', () => {
    expect(passesPatterns('https://example.com/BLOG/x', scopeWith(['/blog/']))).toBe(true);
  });
  it('never runs patterns on a URL longer than 2048 chars: it fails include and counts as excluded', () => {
    expect(MAX_PATTERN_URL_LENGTH).toBe(2048);
    const long = `https://example.com/blog/${'x'.repeat(2048)}`;
    expect(passesPatterns(long, scopeWith(['/blog/']))).toBe(false);
    expect(passesPatterns(long, scopeWith([], ['/nomatch/']))).toBe(false);
    expect(passesPatterns(long, scopeWith([]))).toBe(true);
  });
});

describe('isInternal', () => {
  it('defaults to subdomain mode', () => {
    expect(DEFAULT_CRAWL_OPTIONS.crawlScope).toBe('subdomain');
    expect(isInternal('https://blog.example.com/a', scopeWith([]))).toBe(false);
  });
  it('is false for an unparseable URL', () => {
    expect(isInternal('not a url', scopeWith([]))).toBe(false);
  });
});

describe('isInternal: subdomain mode', () => {
  it('includes the start host and its www twin, either direction', () => {
    const s = scopeFor('https://example.com/', 'subdomain');
    expect(isInternal('https://www.example.com/x', s)).toBe(true);
    expect(isInternal('https://EXAMPLE.com./x', s)).toBe(true);
    expect(isInternal('http://example.com:8080/x', s)).toBe(true);
    const w = scopeFor('https://www.example.com/', 'subdomain');
    expect(isInternal('https://example.com/', w)).toBe(true);
    expect(isInternal('https://www.example.com./', w)).toBe(true);
  });
  it('excludes sibling subdomains and other domains', () => {
    const s = scopeFor('https://example.com/', 'subdomain');
    expect(isInternal('https://shop.example.com/', s)).toBe(false);
    expect(isInternal('https://www.www.example.com/', s)).toBe(false);
    expect(isInternal('https://example.org/', s)).toBe(false);
    expect(isInternal('https://notexample.com/', s)).toBe(false);
  });
  it('still treats a stored legacy scopeHost as internal', () => {
    const s = scopeFor('https://example.com/', 'subdomain', 'CDN.other.net');
    expect(isInternal('https://cdn.other.net/', s)).toBe(true);
    expect(isInternal('https://other.net/', s)).toBe(false);
  });
});

describe('isInternal: domain mode', () => {
  it('includes every host under the registered domain', () => {
    const s = scopeFor('https://www.example.com/', 'domain');
    for (const h of ['example.com', 'shop.example.com', 'a.b.example.com', 'Shop.Example.com.']) {
      expect(isInternal(`https://${h}/`, s), h).toBe(true);
    }
    expect(isInternal('https://example.org/', s)).toBe(false);
    expect(isInternal('https://notexample.com/', s)).toBe(false);
  });
  it('respects public suffixes', () => {
    const s = scopeFor('https://shop.example.co.uk/', 'domain');
    expect(isInternal('https://www.example.co.uk/', s)).toBe(true);
    expect(isInternal('https://other.co.uk/', s)).toBe(false);
    expect(isInternal('https://co.uk/', s)).toBe(false);
  });
  it('keeps separate customers of a hosting platform apart (private public-suffix entries)', () => {
    const s = scopeFor('https://alice.github.io/', 'domain');
    expect(isInternal('https://bob.github.io/', s)).toBe(false);
    expect(isInternal('https://www.alice.github.io/', s)).toBe(true);
    expect(isInternal('https://bob.netlify.app/', scopeFor('https://staging.alice.netlify.app/', 'domain'))).toBe(false);
    expect(isInternal('https://a.staging.alice.netlify.app/', scopeFor('https://staging.alice.netlify.app/', 'domain'))).toBe(true);
    // A start on the platform's own suffix has no registered domain: the subdomain rule applies.
    expect(isInternal('https://alice.github.io/', scopeFor('https://github.io/', 'domain'))).toBe(false);
  });
  it('falls back to the subdomain rule when the start host has no registered domain', () => {
    expect(isInternal('http://127.0.0.2/', scopeFor('http://127.0.0.1:3000/', 'domain'))).toBe(false);
    expect(isInternal('http://127.0.0.1:9/', scopeFor('http://127.0.0.1:3000/', 'domain'))).toBe(true);
    expect(isInternal('http://foo.localhost/', scopeFor('http://localhost/', 'domain'))).toBe(false);
    expect(isInternal('http://intranet/', scopeFor('http://intranet/', 'domain'))).toBe(true);
    expect(isInternal('http://other/', scopeFor('http://intranet/', 'domain'))).toBe(false);
    expect(isInternal('http://[::1]:8/', scopeFor('http://[::1]/', 'domain'))).toBe(true);
  });
});

describe('redirectFollow', () => {
  const chain = { startChain: true };
  it('follows an internal target that passes the patterns, whatever the chain', () => {
    expect(redirectFollow('https://example.com/x', scopeWith([]), { startChain: false })).toBe('follow');
    expect(redirectFollow('https://example.com/x', scopeWith([]), chain)).toBe('follow');
  });
  it('skips an external target outside the start chain', () => {
    expect(redirectFollow('https://other.com/x', scopeWith([]), { startChain: false })).toBe('skip');
  });
  it('skips an out-of-scope target even in the start chain (no host adoption)', () => {
    expect(redirectFollow('https://shop.example.com/', scopeFor('https://example.com/', 'subdomain'), chain)).toBe('skip');
    expect(redirectFollow('https://other.com/', scopeFor('https://example.com/', 'domain'), chain)).toBe('skip');
    expect(redirectFollow('http://127.0.0.1/', scopeWith([]), chain)).toBe('skip');
  });
  it('follows the www twin in the start chain', () => {
    expect(redirectFollow('https://www.example.com/', scopeWith([]), chain)).toBe('follow');
  });
  it('applies exclude patterns in the start chain too', () => {
    expect(redirectFollow('https://www.example.com/private/', scopeWith([], ['/private/']), chain)).toBe('skip');
    expect(redirectFollow('https://example.com/private/', scopeWith([], ['/private/']), chain)).toBe('skip');
  });
  it('never applies include patterns in the start chain (they never apply to the start URL)', () => {
    expect(redirectFollow('https://www.example.com/', scopeWith(['/blog/']), chain)).toBe('follow');
    expect(redirectFollow('https://example.com/home', scopeWith(['/blog/']), chain)).toBe('follow');
    // Outside the start chain include still applies.
    expect(redirectFollow('https://example.com/home', scopeWith(['/blog/']), { startChain: false })).toBe('skip');
  });
});
