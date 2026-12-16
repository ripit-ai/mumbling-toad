import { describe, expect, it } from 'vitest';
import { applyPatternEdit } from './pattern-list-editor.js';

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
