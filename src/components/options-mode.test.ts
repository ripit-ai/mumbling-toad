import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { UA_PRESETS } from '../constants.js';
import {
  crawlScopeLabel, displayOptionValue, editableFields, maxPagesMessage, runtimeOverrides, toggleCrawlScope, userAgentLabel,
} from './options-mode.js';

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

describe('userAgentLabel', () => {
  it('names the preset whose UA string is set', () => {
    expect(userAgentLabel(DEFAULT_CRAWL_OPTIONS)).toBe('User-Agent (MumblingToad)');
    expect(userAgentLabel({ userAgent: UA_PRESETS[2]!.userAgent })).toBe('User-Agent (Googlebot Desktop)');
  });

  it('says Custom for any other UA string', () => {
    expect(userAgentLabel({ userAgent: 'MyBot/1.0' })).toBe('User-Agent (Custom)');
  });
});

describe('crawl scope field', () => {
  it('shows Subdomain by default and Domain after a toggle', () => {
    expect(crawlScopeLabel(DEFAULT_CRAWL_OPTIONS.crawlScope)).toBe('Subdomain (www included)');
    expect(crawlScopeLabel(toggleCrawlScope(DEFAULT_CRAWL_OPTIONS.crawlScope))).toBe('Domain (all subdomains)');
    expect(toggleCrawlScope('domain')).toBe('subdomain');
  });
  it('is editable for a new crawl and locked on a stored session', () => {
    expect(editableFields('edit')).toContain('crawlScope');
    expect(editableFields('runtime-only')).not.toContain('crawlScope');
  });
});
