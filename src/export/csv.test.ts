import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { screenshotFile } from '../storage/paths.js';
import { tmpDir } from '../storage/test-helpers.js';
import { makePage } from '../test-support/pages.js';
import { CSV_COLUMNS, exportToCsv } from './csv.js';

/** Minimal RFC 4180 parser (test-only; no csv-parse dependency). Returns records keyed by header. */
function parse(csv: string): Record<string, string>[] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); records.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); records.push(row); }
  const [header = [], ...data] = records;
  return data.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function exportAndRead(pages: Parameters<typeof exportToCsv>[0]): string {
  const path = join(tmpDir(), 'out.csv');
  exportToCsv(pages, path, '/d/crawls.db', 1);
  return readFileSync(path, 'utf8');
}

describe('CSV_COLUMNS', () => {
  it("is today's 11 columns (with indexabilityReasons) plus canonical, fetchStatus, crawlDepth, redirects, link counts, audit fields and issues", () => {
    expect(CSV_COLUMNS).toEqual([
      'url', 'finalUrl', 'statusCode', 'title',
      'isIndexable', 'indexabilityReasons',
      'metaDescription', 'h1', 'wordCount',
      'responseTimeMs', 'contentType',
      'canonical', 'fetchStatus', 'crawlDepth',
      'redirectUrl', 'redirectType', 'outlinksCount',
      'inlinksCount', 'uniqueInlinksCount', 'screenshot',
      'h1Second', 'h2', 'titleCount', 'metaDescriptionCount', 'h1Count', 'h2Count', 'linkScore', 'inSitemap', 'schemaTypes', 'ttfbMs', 'htmlBytes', 'issues',
    ]);
  });
});

describe('exportToCsv: fetch measurements', () => {
  it('writes raw numbers, empty when not recorded', () => {
    const rows = parse(exportAndRead([
      makePage('https://e.com/a', { ttfbMs: 120, htmlBytes: 4096 }),
      makePage('https://e.com/b'),
    ]));
    expect(rows.map((r) => [r['ttfbMs'], r['htmlBytes']])).toEqual([['120', '4096'], ['', '']]);
  });
});

describe('exportToCsv: structured data', () => {
  it('writes the schema types joined, empty when there are none', () => {
    const rows = parse(exportAndRead([
      makePage('https://e.com/a', { structured: { types: ['Article', 'BreadcrumbList'], jsonLdBlocks: 2, errors: [], microdata: 0 } }),
      makePage('https://e.com/b'),
    ]));
    expect(rows.map((r) => r['schemaTypes'])).toEqual(['Article, BreadcrumbList', '']);
  });
});

describe('exportToCsv', () => {
  it('writes a header equal to CSV_COLUMNS', () => {
    const csv = exportAndRead([]);
    expect(csv.trim()).toBe(CSV_COLUMNS.join(','));
  });

  it('writes the absolute screenshot path, empty when there is none', () => {
    const path = join(tmpDir(), 'out.csv');
    const withShot = makePage('https://example.com/a', { screenshotPath: 'crawls.screenshots/1/ab.png' });
    exportToCsv([withShot, makePage('https://example.com/b')], path, '/d/crawls.db', 1);
    const rows = parse(readFileSync(path, 'utf8'));
    expect(rows[0]!['screenshot']).toBe(screenshotFile(resolve('/d/crawls.db'), 1, 'https://example.com/a').absolute);
    expect(rows[1]!['screenshot']).toBe('');
  });

  it('derives the screenshot path from the session and URL, ignoring an absolute or ".." stored path', () => {
    const path = join(tmpDir(), 'out.csv');
    exportToCsv([
      makePage('https://example.com/a', { screenshotPath: '/etc/passwd' }),
      makePage('https://example.com/b', { screenshotPath: '../../secret.png' }),
    ], path, '/d/crawls.db', 4);
    const rows = parse(readFileSync(path, 'utf8'));
    expect(rows[0]!['screenshot']).toBe(screenshotFile(resolve('/d/crawls.db'), 4, 'https://example.com/a').absolute);
    expect(rows[1]!['screenshot']).toBe(screenshotFile(resolve('/d/crawls.db'), 4, 'https://example.com/b').absolute);
  });

  it('writes one row per page', () => {
    const pages = [1, 2, 3].map((i) => makePage(`https://example.com/p${i}`, { seq: i }));
    const rows = parse(exportAndRead(pages)) as Record<string, string>[];
    expect(rows.map((r) => r['url'])).toEqual(pages.map((p) => p.url));
  });

  it('joins indexability reasons with "; " and writes the new columns', () => {
    const page = makePage('https://example.com/a', {
      isIndexable: false,
      indexabilityReasons: ['noindex meta tag', 'canonical mismatch'],
      canonical: 'https://example.com/b',
      fetchStatus: 'ok',
      crawlDepth: 2,
    });
    const [row] = parse(exportAndRead([page])) as Record<string, string>[];
    expect(row!['indexabilityReasons']).toBe('noindex meta tag; canonical mismatch');
    expect(row!['canonical']).toBe('https://example.com/b');
    expect(row!['fetchStatus']).toBe('ok');
    expect(row!['crawlDepth']).toBe('2');
  });

  it('writes outlinksCount, empty when unknown', () => {
    const rows = parse(exportAndRead([
      makePage('https://example.com/a', { outlinksCount: 3 }),
      makePage('https://example.com/b', { outlinksCount: null }),
    ])) as Record<string, string>[];
    expect(rows.map((r) => r['outlinksCount'])).toEqual(['3', '']);
  });

  it('writes inlinksCount and uniqueInlinksCount, empty before analysis', () => {
    const rows = parse(exportAndRead([
      makePage('https://example.com/a', { inlinksCount: 3, uniqueInlinksCount: 2 }),
      makePage('https://example.com/b'),
    ])) as Record<string, string>[];
    expect(rows.map((r) => [r['inlinksCount'], r['uniqueInlinksCount']])).toEqual([['3', '2'], ['', '']]);
  });

  it('writes redirectUrl and redirectType, empty when absent', () => {
    const hop = makePage('https://example.com/old', {
      statusCode: 301, fetchStatus: 'redirect', redirectUrl: 'https://example.com/new', redirectType: '301',
    });
    const [hopRow, plainRow] = parse(exportAndRead([hop, makePage('https://example.com/new')])) as Record<string, string>[];
    expect(hopRow!['redirectUrl']).toBe('https://example.com/new');
    expect(hopRow!['redirectType']).toBe('301');
    expect(plainRow!['redirectUrl']).toBe('');
    expect(plainRow!['redirectType']).toBe('');
  });

  it('writes an empty status code for rows without a response', () => {
    const page = makePage('https://example.com/x', {
      statusCode: null,
      fetchStatus: 'network-error',
      errorMessage: 'ETIMEDOUT',
    });
    const [row] = parse(exportAndRead([page])) as Record<string, string>[];
    expect(row!['statusCode']).toBe('');
    expect(row!['fetchStatus']).toBe('network-error');
  });

  it('escapes commas and quotes', () => {
    const page = makePage('https://example.com/q', { title: 'Hello, "world"' });
    const csv = exportAndRead([page]);
    expect(csv).toContain('"Hello, ""world"""');
    const [row] = parse(csv) as Record<string, string>[];
    expect(row!['title']).toBe('Hello, "world"');
  });

  it('consumes a generator lazily in batches', () => {
    let yielded = 0;
    function* gen() {
      for (let i = 0; i < 12_000; i++) {
        yielded++;
        yield makePage(`https://example.com/p${i}`, { seq: i + 1 });
      }
    }
    const rows = parse(exportAndRead(gen())) as unknown[];
    expect(rows).toHaveLength(12_000);
    expect(yielded).toBe(12_000);
  });

  it('writes issue ids joined with ;', () => {
    const path = join(tmpDir(), 'out.csv');
    exportToCsv([makePage('https://example.com/a')], path, '/d/crawls.db', 1, () => ['a', 'b']);
    const [row] = parse(readFileSync(path, 'utf8'));
    expect(row!['issues']).toBe('a;b');
  });

  it('writes an empty issues cell without an issuesFor', () => {
    const [row] = parse(exportAndRead([makePage('https://example.com/a')]));
    expect(row!['issues']).toBe('');
  });

  it('writes the audit fields and link score, empty when unknown', () => {
    const [full, empty] = parse(exportAndRead([
      makePage('https://example.com/a', {
        h1Second: 'Second', h2: 'Sub', titleCount: 1, metaDescriptionCount: 2, h1Count: 2, h2Count: 3, linkScore: 42,
      }),
      makePage('https://example.com/b'),
    ]));
    expect(full).toMatchObject({
      h1Second: 'Second', h2: 'Sub', titleCount: '1', metaDescriptionCount: '2', h1Count: '2', h2Count: '3', linkScore: '42',
    });
    expect(empty).toMatchObject({
      h1Second: '', h2: '', titleCount: '', metaDescriptionCount: '', h1Count: '', h2Count: '', linkScore: '',
    });
  });

  it('neutralizes spreadsheet formulas in scraped values', () => {
    const page = makePage('https://example.com/f', {
      title: '=HYPERLINK("http://evil","x")',
      h1: '+1+cmd',
      metaDescription: '-2+3',
      canonical: '@SUM(A1)',
    });
    const [row] = parse(exportAndRead([page]));
    expect(row!['title']).toBe(`'=HYPERLINK("http://evil","x")`);
    expect(row!['h1']).toBe(`'+1+cmd`);
    expect(row!['metaDescription']).toBe(`'-2+3`);
    expect(row!['canonical']).toBe(`'@SUM(A1)`);
    // Ordinary values are untouched.
    expect(row!['url']).toBe('https://example.com/f');
  });
});
