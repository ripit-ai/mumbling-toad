import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { displayOptionValue, editableFields, maxPagesMessage, runtimeOverrides } from './options-mode.js';

describe('editableFields', () => {
  it('edit mode allows every field', () => {
    expect(editableFields('edit').sort()).toEqual(Object.keys(DEFAULT_CRAWL_OPTIONS).sort());
  });

  it('runtime-only mode allows max pages, concurrency and request delay', () => {
    expect(editableFields('runtime-only')).toEqual(['maxPages', 'maxConcurrency', 'requestDelayMs']);
  });

  it('read-only mode allows nothing', () => {
    expect(editableFields('read-only')).toEqual([]);
  });
});

describe('runtimeOverrides', () => {
  it('returns only the runtime values that changed', () => {
    const after = { ...DEFAULT_CRAWL_OPTIONS, maxPages: 5, maxDepth: 99 };
    expect(runtimeOverrides(DEFAULT_CRAWL_OPTIONS, after)).toEqual({ maxPages: 5 });
  });

  it('returns an empty object when nothing changed', () => {
    expect(runtimeOverrides(DEFAULT_CRAWL_OPTIONS, { ...DEFAULT_CRAWL_OPTIONS })).toEqual({});
  });
});

describe('terminal-safe rendering of stored values', () => {
  const evil = 'ua\u001b]0;x\u0007';
  it('strips control characters from displayed option values', () => {
    expect(displayOptionValue(evil)).not.toContain("\u001b");
    expect(displayOptionValue(5)).toBe('5');
  });
  it('strips control characters from the max pages note', () => {
    expect(maxPagesMessage(1, evil as unknown as number)).not.toContain("\u001b");
  });
});
