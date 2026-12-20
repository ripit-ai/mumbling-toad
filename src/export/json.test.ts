import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { CrawlStats } from '../crawler/types.js';
import { screenshotFile } from '../storage/paths.js';
import { tmpDir } from '../storage/test-helpers.js';
import { makePage } from '../test-support/pages.js';
import { exportToJson, type JsonSessionMeta } from './json.js';

const stats: CrawlStats = {
  pagesCrawled: 2,
  pagesInQueue: 0,
  errors: 0,
  blockedByRobots: 0,
  startTime: 1736936000000,
  endTime: 1736936060000,
  uniqueUrlsFound: 2,
  indexableCount: 2,
  nonIndexableCount: 0,
  statusCodes: { '2xx': 2 },
  contentTypes: { 'text/html': 2 },
  totalResponseTimeMs: 20,
  pausedDurationMs: 0,
};

const session: JsonSessionMeta = {
  id: 7,
  startUrl: 'https://example.com/',
  options: DEFAULT_CRAWL_OPTIONS,
  startedAt: 1736936000000,
  endedAt: 1736936100000,
};

function exportAndParse(pages: Parameters<typeof exportToJson>[2]) {
  const path = join(tmpDir(), 'out.json');
  exportToJson(session, stats, pages, path, '/d/crawls.db');
  return JSON.parse(readFileSync(path, 'utf8')) as {
    session: JsonSessionMeta;
    stats: CrawlStats;
    pages: Record<string, unknown>[];
  };
}

describe('exportToJson', () => {
  it('writes session metadata, stats and pages', () => {
    const pages = [makePage('https://example.com/a', { seq: 1 }), makePage('https://example.com/b', { seq: 2 })];
    const out = exportAndParse(pages);
    expect(out.session).toEqual(session);
    expect(out.session.id).toBe(7);
    expect(out.stats).toEqual(stats);
    expect(out.pages.map((p) => p['url'])).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('carries the relative screenshot path and the absolute one', () => {
    const path = join(tmpDir(), 'out.json');
    exportToJson(session, stats, [
      makePage('https://example.com/a', { screenshotPath: 'crawls.screenshots/1/ab.png' }),
      makePage('https://example.com/b'),
    ], path, '/d/crawls.db');
    const out = JSON.parse(readFileSync(path, 'utf8')) as { pages: Record<string, unknown>[] };
    expect(out.pages[0]).toMatchObject({
      screenshotPath: 'crawls.screenshots/1/ab.png',
      screenshot: screenshotFile(resolve('/d/crawls.db'), 7, 'https://example.com/a').absolute,
    });
    expect(out.pages[1]).toMatchObject({ screenshotPath: null, screenshot: null });
  });

  it('derives the screenshot path from the session and URL, ignoring an absolute or ".." stored path', () => {
    const out = exportAndParse([
      makePage('https://example.com/a', { screenshotPath: '/etc/passwd' }),
      makePage('https://example.com/b', { screenshotPath: '../../secret.png' }),
    ]);
    expect(out.pages[0]!['screenshot']).toBe(screenshotFile(resolve('/d/crawls.db'), 7, 'https://example.com/a').absolute);
    expect(out.pages[1]!['screenshot']).toBe(screenshotFile(resolve('/d/crawls.db'), 7, 'https://example.com/b').absolute);
  });

  it('keeps every page field but the binary content signature, including the new ones', () => {
    const page = makePage('https://example.com/x', {
      statusCode: null,
      fetchStatus: 'network-error',
      errorMessage: 'ETIMEDOUT',
      indexabilityReasons: ['no response'],
      crawlDepth: 3,
    });
    const [p] = exportAndParse([page]).pages;
    const fields: Partial<typeof page> = { ...page };
    delete fields.contentMinhash;
    expect(p).toEqual({ ...JSON.parse(JSON.stringify(fields)), screenshot: null });
  });

  it('writes an empty pages array when there are no pages', () => {
    expect(exportAndParse([]).pages).toEqual([]);
  });

  it('streams a large generator into valid JSON', () => {
    function* gen() {
      for (let i = 0; i < 12_000; i++) yield makePage(`https://example.com/p${i}`, { seq: i + 1 });
    }
    const out = exportAndParse(gen());
    expect(out.pages).toHaveLength(12_000);
    expect(out.pages[11_999]!['url']).toBe('https://example.com/p11999');
  });
});

describe('exportToJson: content signature', () => {
  it('leaves the binary MinHash signature out of each page', () => {
    const page = { ...makePage('https://e.com/'), contentHash: 'abc', contentMinhash: new Uint8Array(256) };
    const out = exportAndParse([page]);
    expect(out.pages[0]).not.toHaveProperty('contentMinhash');
    expect(out.pages[0]).toHaveProperty('contentHash', 'abc');
  });
});
