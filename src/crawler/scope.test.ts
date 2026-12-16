import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { vi } from 'vitest';
import {
  addScopeHost, compilePatterns, createScope, isInternal, isPrivateHost, MAX_PATTERN_LENGTH, MAX_PATTERN_URL_LENGTH,
  MAX_PATTERNS, passesPatterns, redirectFollow, validatePattern,
} from './scope.js';

const scopeWith = (include: string[], exclude: string[] = [], scopeHost: string | null = null) =>
  createScope('https://example.com/', { ...DEFAULT_CRAWL_OPTIONS, include, exclude }, scopeHost);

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
  it('treats the start host and scopeHost as internal, other subdomains as external', () => {
    const s = scopeWith([], [], 'www.example.com');
    expect(isInternal('https://example.com/a', s)).toBe(true);
    expect(isInternal('https://www.example.com/a', s)).toBe(true);
    expect(isInternal('https://blog.example.com/a', s)).toBe(false);
  });
  it('addScopeHost adds a host', () => {
    const s = scopeWith([]);
    addScopeHost(s, 'WWW.Example.com');
    expect(isInternal('https://www.example.com/', s)).toBe(true);
  });
  it('is false for an unparseable URL', () => {
    expect(isInternal('not a url', scopeWith([]))).toBe(false);
  });
});

describe('isPrivateHost', () => {
  it('is true for loopback, private, link-local and unique-local hosts', () => {
    for (const host of [
      'localhost', 'app.localhost', '127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255',
      '192.168.1.1', '169.254.169.254', '0.0.0.0', '[::1]', '::1', '[::]', '[fc00::1]', '[fd12:3456::1]',
      '[fe80::1]', '[febf::1]', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]',
      // Trailing dots name the same host; CGNAT 100.64.0.0/10.
      'localhost.', 'foo.localhost.', '127.0.0.1.', '100.64.0.1', '100.127.255.255',
    ]) {
      expect(isPrivateHost(host), host).toBe(true);
    }
  });
  it('is false for public names and addresses', () => {
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '[2001:db8::1]', '[fec0::1]', 'localhost.example.com', '100.63.255.255', '100.128.0.1', 'example.com.']) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });
});

describe('redirectFollow', () => {
  const pub = { startChain: true, startHost: 'example.com' };
  it('follows an internal target that passes the patterns, whatever the chain', () => {
    expect(redirectFollow('https://example.com/x', scopeWith([]), { ...pub, startChain: false })).toBe('follow');
    expect(redirectFollow('https://example.com/x', scopeWith([]), pub)).toBe('follow');
  });
  it('skips an external target outside the start chain', () => {
    expect(redirectFollow('https://other.com/x', scopeWith([]), { ...pub, startChain: false })).toBe('skip');
  });
  it('adopts a new public host in the start chain', () => {
    expect(redirectFollow('https://www.example.com/', scopeWith([]), pub)).toBe('adopt');
  });
  it('applies exclude patterns in the start chain too', () => {
    expect(redirectFollow('https://www.example.com/private/', scopeWith([], ['/private/']), pub)).toBe('skip');
    expect(redirectFollow('https://example.com/private/', scopeWith([], ['/private/']), pub)).toBe('skip');
  });
  it('never applies include patterns in the start chain (they never apply to the start URL)', () => {
    expect(redirectFollow('https://www.example.com/', scopeWith(['/blog/']), pub)).toBe('adopt');
    expect(redirectFollow('https://example.com/home', scopeWith(['/blog/']), pub)).toBe('follow');
    // Outside the start chain include still applies.
    expect(redirectFollow('https://example.com/home', scopeWith(['/blog/']), { ...pub, startChain: false })).toBe('skip');
    // The private-host guard still applies.
    expect(redirectFollow('http://127.0.0.1/', scopeWith(['/blog/']), pub)).toBe('skip');
  });
  it('refuses to adopt a private or loopback host from a public start URL', () => {
    for (const target of ['http://127.0.0.1/', 'http://localhost:8080/', 'http://169.254.169.254/latest/', 'http://10.0.0.5/', 'http://[::1]/', 'http://[fd00::1]/']) {
      expect(redirectFollow(target, scopeWith([]), pub), target).toBe('skip');
    }
  });
  it('adopts a private host when the start URL host is itself private (local and staging crawls)', () => {
    const local = createScope('http://localhost:3000/', DEFAULT_CRAWL_OPTIONS, null);
    expect(redirectFollow('http://127.0.0.1:3000/', local, { startChain: true, startHost: 'localhost' })).toBe('adopt');
    const lan = createScope('http://192.168.1.10/', DEFAULT_CRAWL_OPTIONS, null);
    expect(redirectFollow('http://10.0.0.2/', lan, { startChain: true, startHost: '192.168.1.10' })).toBe('adopt');
  });
});
