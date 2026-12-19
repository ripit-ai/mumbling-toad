import { describe, expect, it } from 'vitest';
import type { SitemapRecord } from '../storage/sitemaps.js';
import type { CappedFetch } from './http-client.js';
import { discoverSitemaps, readSitemapXml, robotsSitemaps, type SitemapLimits } from './sitemaps.js';

const E = 'https://e.com';
const urlset = (...locs: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs
    .map((l) => `<url><loc>${l}</loc><lastmod>2026-01-01</lastmod></url>`)
    .join('')}</urlset>`;
const index = (...locs: string[]) =>
  `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs
    .map((l) => `<sitemap><loc>${l}</loc></sitemap>`)
    .join('')}</sitemapindex>`;
const ok = (body: string, over: Partial<CappedFetch> = {}): CappedFetch => ({
  finalUrl: '', status: 200, contentType: 'application/xml', body, sizeBytes: body.length, overLimit: false, error: null, ...over,
});
const status = (code: number): CappedFetch => ok('', { status: code, contentType: 'text/html' });

describe('robotsSitemaps', () => {
  it('reads Sitemap lines, any case, http(s) only, once each', () => {
    expect(robotsSitemaps(`User-agent: *\nDisallow: /x\nSITEMAP: ${E}/a.xml\nsitemap:${E}/b.xml # main\nSitemap: ftp://e.com/c\nSitemap: ${E}/a.xml\n`))
      .toEqual([`${E}/a.xml`, `${E}/b.xml`]);
  });
});

describe('readSitemapXml', () => {
    it('reads hostile input in linear time: many <loc> openings with no closing tag', () => {
        const body = `<urlset><url><loc>https://e.com/a</loc></url>${'<loc>'.repeat(40_000)}`;
        const started = performance.now();
        expect(readSitemapXml(body, 50_000)).toEqual({ kind: 'urlset', locs: ['https://e.com/a'], overLimit: false });
        expect(performance.now() - started).toBeLessThan(500);
    });

  it('reads a urlset, decoding entities and CDATA and trimming', () => {
    expect(readSitemapXml(urlset(`${E}/a?x=1&amp;y=2`, ` <![CDATA[${E}/b]]> `), 10)).toEqual({
      kind: 'urlset', locs: [`${E}/a?x=1&y=2`, `${E}/b`], overLimit: false,
    });
  });

  it('reads a sitemap index, and namespaced elements', () => {
    expect(readSitemapXml(index(`${E}/s1.xml`), 10)).toMatchObject({ kind: 'index', locs: [`${E}/s1.xml`] });
    expect(readSitemapXml(`<sm:urlset xmlns:sm="x"><sm:url><sm:loc>${E}/n</sm:loc></sm:url></sm:urlset>`, 10))
      .toMatchObject({ kind: 'urlset', locs: [`${E}/n`] });
  });

  it('reads a plain-text sitemap (one URL per line)', () => {
    expect(readSitemapXml(`${E}/t1\r\n\n${E}/t2\nnot a url\n`, 10)).toEqual({ kind: 'text', locs: [`${E}/t1`, `${E}/t2`], overLimit: false });
  });

  it('calls an HTML page or other content invalid', () => {
    expect(readSitemapXml('<!DOCTYPE html><html><body><a href="https://e.com/a">a</a></body></html>', 10).kind).toBe('invalid');
    expect(readSitemapXml('', 10).kind).toBe('invalid');
  });

  it('stops after maxLocs and flags the sitemap over its limit', () => {
    expect(readSitemapXml(urlset(`${E}/1`, `${E}/2`, `${E}/3`), 2)).toEqual({ kind: 'urlset', locs: [`${E}/1`, `${E}/2`], overLimit: true });
  });

  it('keeps the locs of a truncated document', () => {
    const doc = urlset(`${E}/1`, `${E}/2`);
    expect(readSitemapXml(doc.slice(0, doc.indexOf(`${E}/2`) + 5), 10).locs).toEqual([`${E}/1`]);
  });
});

describe('discoverSitemaps', () => {
    it('queues no more child sitemaps than it may fetch, however many nested indexes list', async () => {
        let n = 0;
        const fetch = async (url: string) => {
            const children = Array.from({ length: 5_000 }, () => `<sitemap><loc>https://e.com/s${n++}.xml</loc></sitemap>`);
            return ok(`<sitemapindex>${children.join('')}</sitemapindex>`, { finalUrl: url });
        };
        const records: SitemapRecord[] = [];
        const started = performance.now();
        await discoverSitemaps({
            startUrl: 'https://e.com/', fetch, inScope: () => true, onSitemap: (r) => records.push(r), onUrls: () => {},
            signal: new AbortController().signal, limits: { maxSitemaps: 200, maxUrlsPerSitemap: 5_000 },
        });
        expect(records).toHaveLength(200);
        // Unbounded, the 200 indexes would queue (and canonicalize) a million child URLs.
        expect(performance.now() - started).toBeLessThan(1_500);
    });

  async function run(
    responses: Record<string, CappedFetch>,
    opts: { inScope?: (u: string) => boolean; limits?: Partial<SitemapLimits>; signal?: AbortSignal } = {},
  ) {
    const fetched: string[] = [];
    const sitemaps: SitemapRecord[] = [];
    const urls: [string, string[]][] = [];
    const result = await discoverSitemaps({
      startUrl: `${E}/start`,
      fetch: async (url) => {
        fetched.push(url);
        return responses[url] ?? status(404);
      },
      inScope: opts.inScope ?? ((u) => u.startsWith(E)),
      onSitemap: (r) => sitemaps.push({ ...r, fetchedAt: 0 }),
      onUrls: (sitemap, list) => {
        urls.push([sitemap, list]);
      },
      signal: opts.signal ?? new AbortController().signal,
      limits: opts.limits,
    });
    return { fetched, sitemaps, urls, result };
  }
  const rec = (url: string, over: Partial<SitemapRecord> = {}): SitemapRecord => ({
    url, statusCode: 200, fetchStatus: 'non-html', errorMessage: null, urlCount: 0, sizeBytes: null, isIndex: false,
    parentUrl: null, overLimit: false, fetchedAt: 0, ...over,
  });

  it('reads the sitemaps robots.txt names, and records their URLs', async () => {
    const body = urlset(`${E}/a`, `${E}/b`);
    const { fetched, sitemaps, urls, result } = await run({
      [`${E}/robots.txt`]: ok(`Sitemap: ${E}/main.xml`, { contentType: 'text/plain' }),
      [`${E}/main.xml`]: ok(body),
    });
    expect(fetched).toEqual([`${E}/robots.txt`, `${E}/main.xml`]);
    expect(sitemaps).toEqual([rec(`${E}/main.xml`, { urlCount: 2, sizeBytes: body.length })]);
    expect(urls).toEqual([[`${E}/main.xml`, [`${E}/a`, `${E}/b`]]]);
    expect(result).toEqual({ sitemaps: 1, urls: 2 });
  });

  it('falls back to /sitemap.xml, and records nothing when that is a 404', async () => {
    const found = await run({ [`${E}/sitemap.xml`]: ok(urlset(`${E}/a`)) });
    expect(found.fetched).toEqual([`${E}/robots.txt`, `${E}/sitemap.xml`]);
    expect(found.sitemaps.map((s) => s.url)).toEqual([`${E}/sitemap.xml`]);
    const none = await run({});
    expect(none.sitemaps).toEqual([]);
    expect(none.result).toEqual({ sitemaps: 0, urls: 0 });
  });

  it('follows a sitemap index, once per sitemap even when indexes list themselves or each other', async () => {
    const { fetched, sitemaps } = await run({
      [`${E}/robots.txt`]: ok(`Sitemap: ${E}/i1.xml`),
      [`${E}/i1.xml`]: ok(index(`${E}/i1.xml`, `${E}/i2.xml`, `${E}/s1.xml`)),
      [`${E}/i2.xml`]: ok(index(`${E}/i1.xml`, `${E}/s1.xml`)),
      [`${E}/s1.xml`]: ok(urlset(`${E}/a`)),
    });
    expect(fetched).toEqual([`${E}/robots.txt`, `${E}/i1.xml`, `${E}/i2.xml`, `${E}/s1.xml`]);
    expect(sitemaps.map((s) => [s.url, s.isIndex, s.parentUrl, s.urlCount])).toEqual([
      [`${E}/i1.xml`, true, null, 0],
      [`${E}/i2.xml`, true, `${E}/i1.xml`, 0],
      [`${E}/s1.xml`, false, `${E}/i1.xml`, 1],
    ]);
  });

  it('records an HTML page, an error status and a failed request as broken sitemaps', async () => {
    const { sitemaps, urls } = await run({
      [`${E}/robots.txt`]: ok(`Sitemap: ${E}/html.xml\nSitemap: ${E}/gone.xml\nSitemap: ${E}/down.xml`),
      [`${E}/html.xml`]: ok('<html><body>Not found</body></html>', { contentType: 'text/html' }),
      [`${E}/down.xml`]: ok('', { status: null, error: 'connect ECONNREFUSED' }),
    });
    expect(sitemaps.map((s) => [s.url, s.statusCode, s.fetchStatus, s.errorMessage])).toEqual([
      [`${E}/html.xml`, 200, 'non-html', 'not an XML sitemap'],
      [`${E}/gone.xml`, 404, 'http-error', null],
      [`${E}/down.xml`, null, 'network-error', 'connect ECONNREFUSED'],
    ]);
    expect(urls).toEqual([]);
  });

  it('records a sitemap outside the crawl scope without fetching it', async () => {
    const { fetched, sitemaps } = await run({ [`${E}/robots.txt`]: ok('Sitemap: https://cdn.test/s.xml') });
    expect(fetched).toEqual([`${E}/robots.txt`]);
    expect(sitemaps).toEqual([rec('https://cdn.test/s.xml', { statusCode: null, fetchStatus: 'network-error', errorMessage: 'outside the crawl scope' })]);
  });

  it('flags a sitemap over its URL limit or byte limit', async () => {
    const { sitemaps } = await run(
      {
        [`${E}/robots.txt`]: ok(`Sitemap: ${E}/many.xml\nSitemap: ${E}/huge.xml`),
        [`${E}/many.xml`]: ok(urlset(`${E}/1`, `${E}/2`, `${E}/3`)),
        [`${E}/huge.xml`]: ok(urlset(`${E}/h`), { overLimit: true }),
      },
      { limits: { maxUrlsPerSitemap: 2 } },
    );
    expect(sitemaps.map((s) => [s.url, s.urlCount, s.overLimit])).toEqual([
      [`${E}/many.xml`, 2, true],
      [`${E}/huge.xml`, 1, true],
    ]);
  });

  it('stops at the crawl-wide URL and sitemap limits', async () => {
    const r = await run(
      {
        [`${E}/robots.txt`]: ok(`Sitemap: ${E}/s1.xml\nSitemap: ${E}/s2.xml\nSitemap: ${E}/s3.xml`),
        [`${E}/s1.xml`]: ok(urlset(`${E}/1`, `${E}/2`)),
        [`${E}/s2.xml`]: ok(urlset(`${E}/3`, `${E}/4`)),
        [`${E}/s3.xml`]: ok(urlset(`${E}/5`)),
      },
      { limits: { maxUrls: 3 } },
    );
    expect(r.urls.flatMap(([, l]) => l)).toEqual([`${E}/1`, `${E}/2`, `${E}/3`]);
    expect(r.sitemaps.at(-1)).toMatchObject({ url: `${E}/s2.xml`, errorMessage: 'sitemap URL limit reached' });
    expect(r.fetched).not.toContain(`${E}/s3.xml`);
    const capped = await run(
      { [`${E}/robots.txt`]: ok(`Sitemap: ${E}/s1.xml\nSitemap: ${E}/s2.xml`), [`${E}/s1.xml`]: ok(urlset(`${E}/1`)) },
      { limits: { maxSitemaps: 1 } },
    );
    expect(capped.fetched).toEqual([`${E}/robots.txt`, `${E}/s1.xml`]);
  });

  it('drops non-http locs and keeps sitemap entries outside the scope (recorded, not crawled)', async () => {
    const { urls } = await run({
      [`${E}/robots.txt`]: ok(`Sitemap: ${E}/s.xml`),
      [`${E}/s.xml`]: ok(urlset(`${E}/a#frag`, 'mailto:x@e.com', 'https://other.test/b')),
    });
    expect(urls).toEqual([[`${E}/s.xml`, [`${E}/a`, 'https://other.test/b']]]);
  });

  it('stops before the next fetch once aborted', async () => {
    const ac = new AbortController();
    const fetched: string[] = [];
    await discoverSitemaps({
      startUrl: `${E}/`,
      fetch: async (url) => {
        fetched.push(url);
        if (url.endsWith('robots.txt')) {
          ac.abort();
          return ok(`Sitemap: ${E}/s.xml`);
        }
        return ok(urlset(`${E}/a`));
      },
      inScope: () => true,
      onSitemap: () => {},
      onUrls: () => {},
      signal: ac.signal,
    });
    expect(fetched).toEqual([`${E}/robots.txt`]);
  });
});
