import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redirectChains } from '../analysis/redirect-chains.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import { Store } from '../storage/store.js';
import { tmpDir } from '../storage/test-helpers.js';
import { makeNewPage, makeSession, seedPages } from '../test-support/pages.js';
import {
  CSV_COLUMNS,
  exportBaseName,
  exportBrokenLinks,
  exportChoice,
  exportCompare,
  exportCustom,
  exportImages,
  exportSitemaps,
  exportXmlSitemap,
  exportIssues,
  exportIssuesSummary,
  exportRedirects,
  exportResults,
} from './index.js';

describe('exportResults', () => {
  let store: Store;
  let sid: number;
  let dir: string;

  beforeEach(() => {
    store = Store.open(':memory:');
    sid = makeSession(store, 'https://example.com/');
    dir = tmpDir();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    store.close();
  });

  it('names files after the sanitized domain and a YYYYMMDD-HHmmss timestamp', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-15T10:30:00.000Z'));
    expect(exportResults(store, sid, 'https://my_site.com:8080', dir)).toEqual({
      csvPath: join(dir, 'my-site-com-8080-20250115-103000.csv'),
      jsonPath: join(dir, 'my-site-com-8080-20250115-103000.json'),
    });
    expect(exportResults(store, sid, 'http://SUB.Example.COM', dir).csvPath).toBe(
      join(dir, 'sub-example-com-20250115-103000.csv'),
    );
  });

  it('defaults to the current working directory', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-15T10:30:00.000Z'));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    expect(exportResults(store, sid, 'https://example.com').csvPath).toBe(
      join(dir, 'example-com-20250115-103000.csv'),
    );
  });

  it('writes a CSV whose header equals CSV_COLUMNS', () => {
    seedPages(store, sid, 3, 'https://example.com');
    const { csvPath } = exportResults(store, sid, 'example.com', dir);
    const lines = readFileSync(csvPath, 'utf8').trim().split('\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(4);
  });

  it('writes JSON with the session metadata, stats and pages', () => {
    seedPages(store, sid, 3, 'https://example.com');
    const { jsonPath } = exportResults(store, sid, 'example.com', dir);
    const out = JSON.parse(readFileSync(jsonPath, 'utf8'));
    expect(out.session.id).toBe(sid);
    expect(out.session.startUrl).toBe('https://example.com/');
    expect(out.session.options).toBeDefined();
    expect(out.stats.pagesCrawled).toBe(3);
    expect(out.pages).toHaveLength(3);
  });

  it('writes TTFB and HTML size on each JSON page', () => {
    store.pages.upsert(sid, makeNewPage('https://example.com/sized', { ttfbMs: 120, htmlBytes: 4096 }));
    const { jsonPath } = exportResults(store, sid, 'example.com', dir);
    const pages = JSON.parse(readFileSync(jsonPath, 'utf8')).pages as { url: string }[];
    expect(pages.find((p) => p.url.endsWith('/sized'))).toMatchObject({ ttfbMs: 120, htmlBytes: 4096 });
  });

  it('includes rows still waiting in the write buffer', () => {
    seedPages(store, sid, 1, 'https://example.com');
    store.buffer.enqueue(() => {
      store.db
        .prepare('UPDATE pages SET title = ? WHERE session_id = ?')
        .run('buffered', sid);
    });
    const { jsonPath } = exportResults(store, sid, 'example.com', dir);
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).pages[0].title).toBe('buffered');
  });

  it('streams a 12,000-row session through pages.iterate, never reading > 5,000 rows at once', () => {
    seedPages(store, sid, 12_000, 'https://example.com');
    const iterate = vi.spyOn(store.pages, 'iterate');
    const window = vi.spyOn(store.pages, 'window');
    const all = vi.spyOn(store.db, 'prepare');
    const { csvPath, jsonPath } = exportResults(store, sid, 'example.com', dir);

    expect(iterate).toHaveBeenCalled();
    for (const call of iterate.mock.calls) expect(call[1] ?? 5000).toBeLessThanOrEqual(5000);
    for (const call of window.mock.calls) expect(call[2]).toBeLessThanOrEqual(5000);
    // No unbounded SELECT over all pages of the session.
    for (const [sql] of all.mock.calls) {
      if (/FROM pages p/.test(sql) && !/LIMIT/.test(sql) && !/u\.url = \?/.test(sql)) {
        throw new Error(`unbounded page read: ${sql}`);
      }
    }
    expect(readFileSync(csvPath, 'utf8').trim().split('\n')).toHaveLength(12_001);
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).pages).toHaveLength(12_000);
  });

  it('exports only the current query, in its sort order', () => {
    store.pages.upsert(sid, makeNewPage('https://e.com/a', { title: 'b' }));
    store.pages.upsert(sid, makeNewPage('https://e.com/b', { title: 'c', statusCode: 404, fetchStatus: 'http-error' }));
    store.pages.upsert(sid, makeNewPage('https://e.com/c', { title: 'a' }));

    const filtered = exportResults(store, sid, 'e.com', dir, { statusClass: '4xx' });
    const filteredLines = readFileSync(filtered.csvPath, 'utf8').trim().split('\n');
    expect(filteredLines).toHaveLength(2);
    expect(filteredLines[1]).toContain('https://e.com/b');
    expect(JSON.parse(readFileSync(filtered.jsonPath, 'utf8')).pages.map((p: { url: string }) => p.url)).toEqual([
      'https://e.com/b',
    ]);

    // A second directory: both exports may land in the same second, under the same name.
    mkdirSync(join(dir, 'sorted'));
    const sorted = exportResults(store, sid, 'e.com', join(dir, 'sorted'), { sort: 'title', dir: 'desc' });
    const urls = readFileSync(sorted.csvPath, 'utf8').trim().split('\n').slice(1).map((l) => l.split(',')[0]);
    expect(urls).toEqual(['https://e.com/b', 'https://e.com/a', 'https://e.com/c']);
  });

  it("writes each page's issue ids into the issues column", () => {
    seedPages(store, sid, 1, 'https://e.com');
    const urlId = store.urls.idOf(sid, 'https://e.com/p0')!;
    store.issues.replaceForPage(sid, urlId, [
      { issueId: 'title-missing', detail: null },
      { issueId: 'response-4xx', detail: '404' },
    ]);
    const { csvPath } = exportResults(store, sid, 'e.com', dir);
    const [header, row] = readFileSync(csvPath, 'utf8').trim().split('\n');
    expect(header!.split(',').at(-1)).toBe('issues');
    expect(row!.split(',').at(-1)).toBe('response-4xx;title-missing');
  });
});

describe('reports', () => {
  let store: Store;
  let sid: number;
  let dir: string;

  beforeEach(() => {
    store = Store.open(':memory:');
    sid = makeSession(store, 'https://e.com/');
    dir = tmpDir();
  });

  afterEach(() => {
    vi.useRealTimers();
    store.close();
  });

  it('names every report with the shared base name and suffix', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T09:08:07.000Z'));
    expect(exportBaseName('https://e.com')).toBe('e-com-20261216-090807');
    const paths = [
      exportIssues(store, sid, 'e.com', dir),
      exportBrokenLinks(store, sid, 'e.com', dir),
      exportRedirects(store, sid, 'e.com', dir),
      exportIssuesSummary(store, sid, 'e.com', dir),
      exportImages(store, sid, 'e.com', dir),
    ];
    const suffixes = ['-issues.csv', '-broken-links.csv', '-redirects.csv', '-issues.md', '-images.csv'];
    paths.forEach((p, i) => {
      expect(p.startsWith(join(dir, 'e-com-20261216-'))).toBe(true);
      expect(p.endsWith(suffixes[i]!)).toBe(true);
      expect(existsSync(p)).toBe(true);
    });
  });

  it('writes the session issues, broken links, redirect chains and summary, flushing the buffer first', async () => {
    store.pages.upsert(sid, makeNewPage('https://e.com/a', { statusCode: 301, fetchStatus: 'redirect', redirectUrl: 'https://e.com/b', redirectType: '301' }));
    store.pages.upsert(sid, makeNewPage('https://e.com/b'));
    store.pages.upsert(sid, makeNewPage('https://e.com/gone', { statusCode: 404, fetchStatus: 'http-error' }));
    store.links.replaceFrom(sid, 'https://e.com/b', [
      { toUrl: 'https://e.com/gone', type: 'hyperlink', anchor: 'Gone', rel: '', nofollow: false, isInternal: true, position: 0 },
    ]);
    await redirectChains.run({ store, sessionId: sid, progress: () => {} });
    // Only the buffered issue below: drop the hits the page writes produced.
    store.db.prepare('DELETE FROM page_issues WHERE session_id = ?').run(sid);
    const goneId = store.urls.idOf(sid, 'https://e.com/gone')!;
    store.buffer.enqueue(() => store.issues.replaceForPage(sid, goneId, [{ issueId: 'response-4xx', detail: '404' }]));

    expect(readFileSync(exportIssues(store, sid, 'e.com', dir), 'utf8').trim().split('\n')).toEqual([
      'issue_id,type,priority,category,issue,url,detail',
      'response-4xx,issue,high,response,4xx client error,https://e.com/gone,404',
    ]);
    expect(readFileSync(exportBrokenLinks(store, sid, 'e.com', dir), 'utf8').trim().split('\n')).toEqual([
      'source,target,anchor,status',
      'https://e.com/b,https://e.com/gone,Gone,404',
    ]);
    expect(readFileSync(exportRedirects(store, sid, 'e.com', dir), 'utf8').trim().split('\n')).toEqual([
      'start,hops,final,final_status,loop,temporary',
      'https://e.com/a,1,https://e.com/b,200,no,no',
    ]);
    const md = readFileSync(exportIssuesSummary(store, sid, 'e.com', dir), 'utf8');
    expect(md).toContain('# Issues summary: https://e.com/');
    expect(md).toContain('| 4xx client error | issue | high | 1 |');
  });

  it('writes one row per sitemap', () => {
    store.sitemaps.upsert(sid, {
      url: 'https://e.com/index.xml', statusCode: 200, fetchStatus: 'non-html', errorMessage: null, urlCount: 0, sizeBytes: 120,
      isIndex: true, parentUrl: null, overLimit: false, fetchedAt: 1,
    });
    store.buffer.enqueue(() => store.sitemaps.upsert(sid, {
      url: 'https://e.com/a.xml', statusCode: 404, fetchStatus: 'http-error', errorMessage: 'not found, really', urlCount: 0,
      sizeBytes: 0, isIndex: false, parentUrl: 'https://e.com/index.xml', overLimit: true, fetchedAt: 1,
    }));
    expect(readFileSync(exportSitemaps(store, sid, 'e.com', dir), 'utf8').trim().split('\n')).toEqual([
      'url,status,fetch_status,urls,size_bytes,index,parent,over_limit,error',
      'https://e.com/index.xml,200,non-html,0,120,yes,,no,',
      'https://e.com/a.xml,404,http-error,0,0,no,https://e.com/index.xml,yes,"not found, really"',
    ]);
  });

  it('generates an XML sitemap of the indexable 200 HTML pages, escaped, split with an index past the limit', () => {
    store.pages.upsert(sid, makeNewPage('https://e.com/'));
    store.pages.upsert(sid, makeNewPage('https://e.com/a?x=1&y=<2>'));
    store.pages.upsert(sid, makeNewPage('https://e.com/noindex', { isIndexable: false, indexabilityReasons: ['noindex'] }));
    store.pages.upsert(sid, makeNewPage('https://e.com/gone', { statusCode: 404, fetchStatus: 'http-error', isIndexable: false }));
    store.pages.upsert(sid, makeNewPage('https://e.com/b'));
    const single = exportXmlSitemap(store, sid, 'https://e.com/', 'e.com', dir);
    expect(single.endsWith('-sitemap.xml')).toBe(true);
    const xml = readFileSync(single, 'utf8');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual([
      'https://e.com/', 'https://e.com/a?x=1&amp;y=&lt;2&gt;', 'https://e.com/b',
    ]);

    const index = exportXmlSitemap(store, sid, 'https://e.com/', 'e.com', dir, 2);
    expect(index.endsWith('-sitemap-index.xml')).toBe(true);
    const locs = [...readFileSync(index, 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]!);
    expect(locs).toHaveLength(2);
    expect(locs.every((l) => /^https:\/\/e\.com\/e-com-\d{8}-\d{6}-sitemap-[12]\.xml$/.test(l))).toBe(true);
    const part2 = readFileSync(index.replace('-sitemap-index.xml', '-sitemap-2.xml'), 'utf8');
    expect([...part2.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(['https://e.com/b']);
  });

  it('writes one row per image, flushing the buffer first', () => {
    const img = (url: string, alt: string | null) => ({ url, alt, hasWidth: true, hasHeight: false, position: 0 });
    store.images.replaceForPage(sid, 'https://e.com/', [img('https://e.com/a.png', 'A, "quoted"'), img('https://cdn.test/b.png', null)]);
    store.buffer.enqueue(() => store.images.upsertResource(sid, {
      url: 'https://e.com/a.png', statusCode: 200, fetchStatus: 'non-html', errorMessage: null, contentType: 'image/png',
      sizeBytes: 2048, responseTimeMs: 3, redirectUrl: null, crawledAt: 1,
    }));
    expect(readFileSync(exportImages(store, sid, 'e.com', dir), 'utf8').trim().split('\n')).toEqual([
      'url,status,content_type,size_bytes,redirect_url,pages,no_alt,alt',
      'https://e.com/a.png,200,image/png,2048,,1,0,"A, ""quoted"""',
      'https://cdn.test/b.png,,,,,1,1,',
    ]);
  });
});

describe('custom export', () => {
  it('writes one column per rule, searches first, raw values', () => {
    const store = Store.open(':memory:');
    const sid = makeSession(store, 'https://e.com/', { customSearch: ['GTM: contains gtm'], customExtraction: ['Price: text .p'] });
    store.pages.upsert(sid, makeNewPage('https://e.com/a', { custom: { GTM: 2, Price: '=1+1' } }));
    store.pages.upsert(sid, makeNewPage('https://e.com/b', { custom: null }));
    const dir = tmpDir();
    const path = exportCustom(store, sid, 'e.com', dir);
    expect(path).toMatch(/-custom\.csv$/);
    expect(readFileSync(path, 'utf8').trim().split('\n')).toEqual(['url,GTM,Price', "https://e.com/a,2,'=1+1"]);
    expect(exportChoice(store, sid, 'custom', 'e.com', dir)[0]).toMatch(/-custom\.csv$/);
    store.close();
  });
});

describe('accessibility export', () => {
  it('writes a row per page and rule, with axe\u2019s wording and link', () => {
    const store = Store.open(':memory:');
    const sid = makeSession(store, 'https://e.com/');
    const page = (path: string, over: Parameters<typeof makeNewPage>[1]) => store.pages.upsert(sid, makeNewPage(`https://e.com${path}`, over));
    page('/a', { accessibility: { engine: 'axe', violations: [
      { rule: 'color-contrast', count: 2, samples: ['<p>=1</p>', '<i>2</i>'] }, { rule: 'region', count: 1, samples: [] }, { rule: 'from-a-newer-axe', count: 1, samples: [] },
    ] } });
    page('/b', { accessibility: { engine: 'html', violations: [{ rule: 'label', count: 1, samples: ['<input>'] }] } });
    page('/ok', { accessibility: { engine: 'axe', violations: [] } });
    page('/gone', { fetchStatus: 'http-error', statusCode: 404, accessibility: { engine: 'html', violations: [{ rule: 'label', count: 1, samples: [] }] } });
    page('/old', { accessibility: null });
    const [path] = exportChoice(store, sid, 'accessibility', 'e.com', tmpDir());
    expect(path).toMatch(/-accessibility\.csv$/);
    const help = (rule: string) => ISSUE_BY_ID.get(`a11y-${rule}`)!.howToFix.replace('See ', '');
    const title = (rule: string) => ISSUE_BY_ID.get(`a11y-${rule}`)!.title;
    expect(readFileSync(path!, 'utf8').trim().split('\n')).toEqual([
      'url,rule,impact,wcag,problem,elements,sample,engine,help',
      `https://e.com/a,color-contrast,serious,1.4.3 (AA),${title('color-contrast')},2,<p>=1</p>,axe,${help('color-contrast')}`,
      `https://e.com/a,region,moderate,best practice,${title('region')},1,,axe,${help('region')}`,
      'https://e.com/a,from-a-newer-axe,,,,1,,axe,',
      `https://e.com/b,label,critical,4.1.2 (A),${title('label')},1,<input>,html,${help('label')}`,
    ]);
    store.close();
  });
});

describe('spelling export', () => {
  it('writes a row per word across the pages, the most widespread first', () => {
    const store = Store.open(':memory:');
    const sid = makeSession(store, 'https://e.com/');
    const page = (path: string, words: [string, number, string | null][], language = 'en') =>
      store.pages.upsert(sid, makeNewPage(`https://e.com${path}`, { spelling: { language, total: words.length, words: words.map(([word, count, suggestion]) => ({ word, count, suggestion })) } }));
    page('/a', [['teh', 2, 'the'], ['acmee', 1, null]]);
    page('/b', [['acmee', 3, null], ['constructorr', 1, 'constructor']]);
    page('/c', [['teh', 1, 'tee']], 'fr');
    store.pages.upsert(sid, makeNewPage('https://e.com/unchecked'));
    const [path] = exportChoice(store, sid, 'spelling', 'e.com', tmpDir());
    expect(path).toMatch(/-spelling\.csv$/);
    expect(readFileSync(path!, 'utf8').trim().split('\n')).toEqual([
      'word,suggestion,pages,occurrences,language,example_url',
      'acmee,,2,4,en,https://e.com/a',
      'constructorr,constructor,1,1,en,https://e.com/b',
      'teh,the,1,2,en,https://e.com/a',
      'teh,tee,1,1,fr,https://e.com/c',
    ]);
    store.close();
  });
});

describe('compare export', () => {
  it('writes every change row, then every issue row', () => {
    const store = Store.open(':memory:');
    const base = makeSession(store, 'https://e.com/');
    const cur = makeSession(store, 'https://e.com/');
    store.pages.upsert(base, makeNewPage('https://e.com/gone', { wordCount: 500 }));
    store.pages.upsert(cur, makeNewPage('https://e.com/new', { wordCount: 500, statusCode: 404, fetchStatus: 'http-error' }));
    const path = exportCompare(store, cur, base, 'e.com', tmpDir());
    expect(path).toMatch(/-compare\.csv$/);
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('kind,url,details,issue_id,issue,priority');
    expect(lines[1]).toBe('added,https://e.com/new,,,,');
    expect(lines[2]).toBe('removed,https://e.com/gone,,,,');
    expect(lines).toContain('new-issue,https://e.com/new,404,response-4xx,4xx client error,high');
    store.close();
  });
});
