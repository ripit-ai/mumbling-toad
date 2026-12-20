import { describe, expect, it } from 'vitest';
import { load } from 'cheerio';
import { runExtractors } from './extractors/index.js';
import { blockedByRobotsPage, failedPage, fieldlessPage, htmlPage, type RowBase } from './page-rows.js';

const TOKEN = 'MumblingToad';
const url = 'https://e.com/a';
const base = (statusCode: number): RowBase & { statusCode: number } => ({
  url, finalUrl: url, statusCode, errorMessage: null, responseTimeMs: 5, ttfbMs: 2, htmlBytes: 100, crawlDepth: 1,
  redirectUrl: null, redirectType: null, outlinksCount: null, crawledAt: 1, contentType: 'text/html',
});

describe('htmlPage', () => {
  const fields = runExtractors({ $: load('<title>Hi</title><h1>H</h1>'), response: new Response(), url, finalUrl: url });
  const page = (status: number, over: Partial<Parameters<typeof htmlPage>[0]> = {}) =>
    htmlPage({ base: base(status), fields, redirect: null, renderFailure: null, outlinksCount: 3, screenshotPath: 's.png', custom: null, robotsToken: TOKEN, ...over });

  it('joins the response, the extracted fields and what they mean for indexing', () => {
    expect(page(200)).toMatchObject({
      url, statusCode: 200, fetchStatus: 'ok', title: 'Hi', h1: 'H', h1Count: 1, outlinksCount: 3, screenshotPath: 's.png',
      isIndexable: true, indexabilityReasons: [], redirectUrl: null, errorMessage: null,
    });
    expect(page(404)).toMatchObject({ fetchStatus: 'http-error', title: 'Hi', isIndexable: false, indexabilityReasons: ['HTTP 404'] });
  });

  it('is a render error whatever the status when the render failed', () => {
    expect(page(404, { renderFailure: 'timeout' })).toMatchObject({
      statusCode: 404, fetchStatus: 'render-error', errorMessage: 'render failed: timeout', indexabilityReasons: ['HTTP 404', 'render failed'],
    });
  });

  it('records where the page redirects', () => {
    expect(page(200, { redirect: { url: 'https://e.com/b', type: 'javascript' } })).toMatchObject({ redirectUrl: 'https://e.com/b', redirectType: 'javascript' });
  });
});

describe('rows without extracted fields', () => {
  it('reads X-Robots-Tag only when given the headers', () => {
    const headers = new Headers({ 'x-robots-tag': 'NoIndex' });
    expect(fieldlessPage(base(200), 'non-html', TOKEN, headers)).toMatchObject({
      xRobotsTag: 'noindex', directives: { all: { noindex: true } }, indexabilityReasons: ['X-Robots-Tag noindex', 'non-HTML content'],
    });
    expect(fieldlessPage(base(301), 'redirect', TOKEN)).toMatchObject({ xRobotsTag: '', directives: null, title: '', indexabilityReasons: ['redirect'] });
  });

  it('keeps the URL asked for and the one that failed', () => {
    expect(failedPage({ url: `${url}#x`, loadedUrl: 'https://e.com/b', crawlDepth: 2 }, 'ECONNRESET', TOKEN)).toMatchObject({
      url, finalUrl: 'https://e.com/b', crawlDepth: 2, statusCode: null, fetchStatus: 'network-error', errorMessage: 'ECONNRESET',
      isIndexable: false, indexabilityReasons: ['no response'],
    });
    expect(failedPage({ url }, 'x', TOKEN)).toMatchObject({ finalUrl: url, crawlDepth: 0 });
  });

  it('marks a robots-blocked URL as never requested', () => {
    expect(blockedByRobotsPage(url)).toMatchObject({
      url, crawlDepth: -1, statusCode: null, fetchStatus: 'blocked-robots', isIndexable: false, indexabilityReasons: ['blocked by robots.txt'],
    });
  });
});
