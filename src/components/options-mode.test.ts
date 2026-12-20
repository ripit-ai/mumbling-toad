import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { UA_PRESETS } from '../constants.js';
import {
  ALL_FIELDS, BROWSER_MEMORY_NOTE, OPTIONS_SECTIONS, crawlScopeLabel, displayOptionValue, editableFields, fieldLocked,
  maxPagesMessage, nextSection, renderJsLabel, runtimeOverrides, screenshotLabel, stepScreenshots, toggleCrawlScope,
  userAgentLabel, parseRenderWait, WAIT_ERROR,
} from './options-mode.js';

describe('editableFields', () => {
  it('edit mode allows every field; credentials are set in a file', () => {
    expect([...editableFields('edit'), 'auth'].sort()).toEqual(Object.keys(DEFAULT_CRAWL_OPTIONS).sort());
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

describe('options sections', () => {
  it('lists the sitemap options after the patterns in Scope', () => {
    expect(OPTIONS_SECTIONS.find((s) => s.id === 'scope')!.fields).toEqual([
      'crawlScope', 'include', 'exclude', 'readSitemaps', 'crawlSitemapUrls',
    ]);
  });

  it('puts the custom rules in their own Custom section, editable only before a crawl', () => {
    expect(OPTIONS_SECTIONS.find((s) => s.id === 'custom')!.fields).toEqual(['customSearch', 'customExtraction']);
    expect(editableFields('edit')).toEqual(expect.arrayContaining(['customSearch', 'customExtraction']));
    expect(editableFields('runtime-only')).not.toContain('customSearch');
  });

  it('puts spelling in a Content section, editable only before a crawl', () => {
    expect(OPTIONS_SECTIONS.find((s) => s.id === 'content')!.fields).toEqual(['spelling', 'spellingIgnore']);
    expect(editableFields('runtime-only')).not.toContain('spelling');
  });

  it('cover every field exactly once', () => {
    const all = OPTIONS_SECTIONS.flatMap((s) => s.fields);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...ALL_FIELDS].sort());
  });

  it('lists Respect meta robots directly after Respect robots.txt in Requests', () => {
    expect(OPTIONS_SECTIONS.find((s) => s.id === 'requests')!.fields).toEqual([
      'userAgent', 'respectRobotsTxt', 'respectMetaRobots', 'robotsUserAgent',
    ]);
  });

  it('defaults Respect meta robots to on, locked once a crawl starts', () => {
    expect(DEFAULT_CRAWL_OPTIONS.respectMetaRobots).toBe(true);
    expect(editableFields('edit')).toContain('respectMetaRobots');
    expect(editableFields('runtime-only')).not.toContain('respectMetaRobots');
  });

  it('nextSection wraps in both directions', () => {
    expect(nextSection('browser', 1)).toBe('content');
    expect(nextSection('content', 1)).toBe('custom');
    expect(nextSection('custom', 1)).toBe('crawl');
    expect(nextSection('crawl', -1)).toBe('custom');
    expect(nextSection('crawl', 1)).toBe('scope');
  });
});

describe('fieldLocked', () => {
  const off = { ...DEFAULT_CRAWL_OPTIONS, renderJs: false };
  const on = { ...DEFAULT_CRAWL_OPTIONS, renderJs: true };
  const browserKeys = ['renderJs', 'blockAssets', 'renderWaitMs', 'screenshots', 'viewport', 'accessibility'] as const;

  it('locks the Browser fields except renderJs while rendering is off', () => {
    expect(fieldLocked('blockAssets', 'edit', off)).toBe(true);
    expect(fieldLocked('blockAssets', 'edit', on)).toBe(false);
    expect(fieldLocked('renderJs', 'edit', off)).toBe(false);
  });

  it('locks every browser field in runtime-only and read-only modes', () => {
    for (const key of browserKeys) {
      expect(fieldLocked(key, 'runtime-only', on)).toBe(true);
      expect(fieldLocked(key, 'read-only', on)).toBe(true);
    }
  });
});

describe('browser labels', () => {
  it('steps and labels screenshots', () => {
    expect(stepScreenshots('full-page', 1)).toBe('off');
    expect(stepScreenshots('off', 1)).toBe('viewport');
    expect(stepScreenshots('off', -1)).toBe('full-page');
    expect(screenshotLabel('off')).toBe('Off');
    expect(screenshotLabel('viewport')).toBe('Viewport');
    expect(screenshotLabel('full-page')).toBe('Full page');
  });

  it('labels JS rendering and the memory note', () => {
    expect(renderJsLabel(true)).toBe('On (headless Chromium)');
    expect(renderJsLabel(false)).toBe('Off');
    expect(BROWSER_MEMORY_NOTE).toBe('Each browser page uses about 100–300 MB of memory.');
  });
});

describe('parseRenderWait', () => {
  it('accepts whole numbers from 0 to 60000, trimming spaces', () => {
    expect(parseRenderWait('0')).toEqual({ ok: true, value: 0 });
    expect(parseRenderWait(' 1500 ')).toEqual({ ok: true, value: 1500 });
    expect(parseRenderWait('60000')).toEqual({ ok: true, value: 60000 });
  });

  it('rejects empty, negative, fractional, non-numeric and too-large values with the wait error', () => {
    for (const bad of ['', '  ', '-1', '1.5', 'abc', '1e3', '60001', '99999999999']) {
      expect(parseRenderWait(bad)).toEqual({ ok: false, error: WAIT_ERROR });
    }
  });
});
