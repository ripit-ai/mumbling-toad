import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { addScopeHost, compilePatterns, createScope, isInternal, passesPatterns, validatePattern } from './scope.js';

const scopeWith = (include: string[], exclude: string[] = [], scopeHost: string | null = null) =>
  createScope('https://example.com/', { ...DEFAULT_CRAWL_OPTIONS, include, exclude }, scopeHost);

describe('validatePattern', () => {
  it('returns an error message for an invalid regex and null for a valid one', () => {
    expect(validatePattern('(')).toEqual(expect.any(String));
    expect(validatePattern('/blog/')).toBeNull();
  });
});

describe('compilePatterns', () => {
  it('compiles case-insensitively and skips invalid sources', () => {
    const res = compilePatterns(['/blog/', '(']);
    expect(res).toHaveLength(1);
    expect(res[0]!.flags).toBe('i');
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
