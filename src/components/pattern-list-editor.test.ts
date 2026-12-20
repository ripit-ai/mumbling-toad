import { describe, expect, it } from 'vitest';
import { applyPatternEdit, typedText, applyWordsEdit, visibleRange } from './pattern-list-editor.js';

describe('applyPatternEdit', () => {
  it('rejects an invalid regex: list unchanged, error returned', () => {
    const list = ['/a/'];
    const res = applyPatternEdit(list, 0, '(');
    expect(res.list).toEqual(['/a/']);
    expect(res.error).toEqual(expect.any(String));
  });
  it('replaces an item, and appends when index equals length', () => {
    expect(applyPatternEdit(['/a/'], 0, '/b/')).toEqual({ list: ['/b/'], error: null });
    expect(applyPatternEdit(['/a/'], 1, '/b/')).toEqual({ list: ['/a/', '/b/'], error: null });
  });
  it('rejects an empty pattern', () => {
    expect(applyPatternEdit(['/a/'], 0, '').error).not.toBeNull();
  });
});

describe('pattern caps (M2)', () => {
  it('refuses a pattern longer than 500 characters', () => {
    const res = applyPatternEdit([], 0, 'a'.repeat(501));
    expect(res.list).toEqual([]);
    expect(res.error).toMatch(/500 characters/);
  });
  it('refuses to add a 51st pattern, but still edits an existing one', () => {
    const full = Array.from({ length: 50 }, (_, i) => `/p${i}/`);
    const res = applyPatternEdit(full, 50, '/new/');
    expect(res.list).toHaveLength(50);
    expect(res.error).toMatch(/50 patterns/);
    expect(applyPatternEdit(full, 3, '/edited/').list[3]).toBe('/edited/');
  });
});

describe('typedText (C1)', () => {
  it('accepts a pasted multi-character regex', () => {
    expect(typedText('/blog/.*\\?page=\\d+', {})).toBe('/blog/.*\\?page=\\d+');
  });
  it('drops control characters and ctrl/meta input', () => {
    expect(typedText('a\x1b[200~b\tc\r\n', {})).toBe('a[200~bc');
    expect(typedText('x', { ctrl: true })).toBe('');
    expect(typedText('x', { meta: true })).toBe('');
  });
});

describe('applyPatternEdit with a validator', () => {
  const validate = (value: string, others: readonly string[]) =>
    value.startsWith('bad') ? 'nope' : others.includes(value) ? 'taken' : null;

  it('adds each word of a pasted list as an entry of its own, once', () => {
    expect(typedText('kowalski\nshopify\r\nzofia', {}, true)).toBe('kowalski shopify  zofia');
    const ok = () => null;
    expect(applyWordsEdit(['acme'], 1, ' kowalski shopify  acme zofia ', ok, 10)).toEqual({ list: ['acme', 'kowalski', 'shopify', 'zofia'], error: null });
    expect(applyWordsEdit(['a', 'b'], 0, 'c d', ok, 10)).toEqual({ list: ['c', 'b', 'd'], error: null });
    expect(applyWordsEdit(['a'], 1, 'c 42', (w) => (w === '42' ? 'no' : null), 10)).toEqual({ list: ['a'], error: 'no' });
    expect(applyWordsEdit(['a'], 1, 'c d', ok, 2).error).toMatch(/At most 2/);
    expect(applyWordsEdit(['a'], 0, ' ', ok, 2)).toEqual({ list: ['a'], error: 'Entry is empty' });
  });

  it('shows the part of a long list around the selected entry', () => {
    expect(visibleRange(5, 0, 10)).toEqual([0, 5]);
    expect(visibleRange(100, 0, 10)).toEqual([0, 10]);
    expect(visibleRange(100, 50, 10)).toEqual([45, 55]);
    expect(visibleRange(100, 99, 10)).toEqual([90, 100]);
  });

  it('uses the validator instead of the regex check, with the other entries', () => {
    expect(applyPatternEdit(['a'], 1, '(', validate)).toEqual({ list: ['a', '('], error: null });
    expect(applyPatternEdit(['a'], 1, 'bad x', validate)).toEqual({ list: ['a'], error: 'nope' });
    expect(applyPatternEdit(['a', 'b'], 1, 'a', validate)).toEqual({ list: ['a', 'b'], error: 'taken' });
    expect(applyPatternEdit(['a', 'b'], 0, 'a', validate)).toEqual({ list: ['a', 'b'], error: null });
    expect(applyPatternEdit(['a', 'b'], 2, 'c', validate, 2)).toEqual({ list: ['a', 'b'], error: 'At most 2 entries are allowed' });
  });
});
