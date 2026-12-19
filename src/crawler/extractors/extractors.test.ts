/**
 * Unit tests for the extractor pipeline (ported from extractor.test.ts) and
 * the extractor-to-indexability flow.
 */

import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { runExtractors, getContentType } from './index.js';
import { validHreflangCode } from './hreflang.js';
import { deriveIndexability } from '../indexability.js';

const fakeResponse = (status: number, headers: Record<string, string | string[]> = {}): Response =>
  new Response(null, {
    status,
    headers: Object.entries(headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map((v): [string, string] => [name, v])
    ),
  });

/** Run extractors then derive indexability, mirroring the engine's flow. */
function analyze(
  html: string,
  opts: { status?: number; headers?: Record<string, string | string[]>; url?: string; loadedUrl?: string; robotsToken?: string } = {}
) {
  const url = opts.url ?? 'https://example.com/';
  const finalUrl = opts.loadedUrl ?? url;
  const status = opts.status ?? 200;
  const response = fakeResponse(status, opts.headers);
  const robotsToken = opts.robotsToken ?? 'MumblingToad';
  const fields = runExtractors({ $: cheerio.load(html), response, url, finalUrl, robotsToken });
  const indexability = deriveIndexability({
    fields,
    robotsToken,
    statusCode: status,
    fetchStatus: status >= 400 ? 'http-error' : 'ok',
    finalUrl,
  });
  return { fields, ...indexability };
}

describe('runExtractors', () => {
  describe('Basic extraction', () => {
    it('should extract title, h1, meta description, and word count', () => {
      const r = analyze(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>Test Page Title</title>
            <meta name="description" content="This is a test description">
          </head>
          <body>
            <h1>Main Heading</h1>
            <p>This is some content with multiple words to count.</p>
          </body>
        </html>
      `, { url: 'https://example.com/test' });

      expect(r.fields.title).toBe('Test Page Title');
      expect(r.fields.h1).toBe('Main Heading');
      expect(r.fields.metaDescription).toBe('This is a test description');
      expect(r.fields.wordCount).toBe(11);
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });

    it('should extract first h1 when multiple h1 tags exist', () => {
      const r = analyze('<body><h1>First H1</h1><h1>Second H1</h1></body>');
      expect(r.fields.h1).toBe('First H1');
    });

    it('should return empty strings for missing title, h1, and meta description', () => {
      const r = analyze('<body><p>Content only</p></body>');
      expect(r.fields.title).toBe('');
      expect(r.fields.h1).toBe('');
      expect(r.fields.metaDescription).toBe('');
      expect(r.fields.wordCount).toBe(2);
    });

    it('should calculate word count correctly with extra whitespace', () => {
      const r = analyze(`
        <body>
          <p>  Multiple   spaces   between   words  </p>
          <p>
            Line breaks
            and tabs
          </p>
        </body>
      `);
      expect(r.fields.wordCount).toBe(8);
    });

    it('should default content-type to text/html when header is missing', () => {
      expect(getContentType(fakeResponse(200))).toBe('text/html');
    });

    it('should extract content-type from response headers', () => {
      expect(getContentType(fakeResponse(200, { 'content-type': 'text/html; charset=utf-8' }))).toBe(
        'text/html; charset=utf-8'
      );
    });

    it('should lowercase robots directives and default them to empty', () => {
      const a = analyze('<head><meta name="robots" content="NoIndex"></head><body>x</body>', {
        headers: { 'x-robots-tag': 'NoFollow' },
      });
      expect(a.fields.metaRobots).toBe('noindex');
      expect(a.fields.xRobotsTag).toBe('nofollow');
      const b = analyze('<body>x</body>');
      expect(b.fields.metaRobots).toBe('');
      expect(b.fields.xRobotsTag).toBe('');
      expect(b.fields.canonical).toBe('');
    });
  });

  describe('Robots meta for our token', () => {
    it('stores the robots meta and the token-named meta joined, ignoring other bots', () => {
      const r = analyze(
        '<head><meta name="robots" content="index"><meta name="MumblingToad" content="NoFollow">' +
          '<meta name="googlebot" content="noindex"></head><body>x</body>'
      );
      expect(r.fields.metaRobots).toBe('index, nofollow');
      expect(r.isIndexable).toBe(true);
    });

    it('combines repeated robots metas', () => {
      const r = analyze('<head><meta name="robots" content="noindex"><meta name="ROBOTS" content="nofollow"></head><body>x</body>');
      expect(r.fields.metaRobots).toBe('noindex, nofollow');
    });

    it('stores only the robots meta without a token', () => {
      const $ = cheerio.load('<head><meta name="robots" content="noindex"><meta name="mumblingtoad" content="nofollow"></head>');
      const fields = runExtractors({ $, response: fakeResponse(200), url: 'https://e.com/', finalUrl: 'https://e.com/' });
      expect(fields.metaRobots).toBe('noindex');
    });

    it('honours a token-named meta noindex', () => {
      const r = analyze('<head><meta name="mumblingtoad" content="noindex"></head><body>x</body>');
      expect(r.isIndexable).toBe(false);
      expect(r.reasons).toEqual(['noindex meta tag']);
    });
  });

  describe('Indexability: noindex meta tag', () => {
    it('should mark page as non-indexable with noindex meta tag', () => {
      const r = analyze('<head><meta name="robots" content="noindex"></head><body>Content</body>');
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('noindex meta tag');
    });

    it('should detect noindex in combined robots directives', () => {
      const r = analyze('<head><meta name="robots" content="noindex, nofollow"></head><body>Content</body>');
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('noindex meta tag');
    });

    it('should be case-insensitive for noindex detection', () => {
      const r = analyze('<head><meta name="robots" content="NoIndex"></head><body>Content</body>');
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('noindex meta tag');
    });
  });

  describe('Indexability: X-Robots-Tag header', () => {
    it('should mark page as non-indexable with X-Robots-Tag string header', () => {
      const r = analyze('<body>Content</body>', { headers: { 'x-robots-tag': 'noindex' } });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('X-Robots-Tag noindex');
    });

    it('should handle X-Robots-Tag as array of headers', () => {
      const r = analyze('<body>Content</body>', { headers: { 'x-robots-tag': ['noindex', 'nofollow'] } });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('X-Robots-Tag noindex');
    });

    it('should be case-insensitive for X-Robots-Tag header', () => {
      const r = analyze('<body>Content</body>', { headers: { 'x-robots-tag': 'NoIndex' } });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('X-Robots-Tag noindex');
    });
  });

  describe('Indexability: canonical mismatch', () => {
    it('should mark page as non-indexable when canonical URL differs', () => {
      const r = analyze('<head><link rel="canonical" href="https://example.com/other-page"></head><body>Content</body>', {
        url: 'https://example.com/this-page',
      });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('canonical mismatch');
    });

    it('should resolve relative canonical URLs correctly', () => {
      const r = analyze('<head><link rel="canonical" href="/page"></head><body>Content</body>', {
        url: 'https://example.com/page',
      });
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });

    it('should normalize URLs and ignore trailing slashes', () => {
      const r = analyze('<head><link rel="canonical" href="https://example.com/page"></head><body>Content</body>', {
        url: 'https://example.com/page/',
      });
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });

    it('should normalize URLs and ignore fragments', () => {
      const r = analyze('<head><link rel="canonical" href="https://example.com/page#section"></head><body>Content</body>', {
        url: 'https://example.com/page',
      });
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });
  });

  describe('Indexability: HTTP status codes', () => {
    it('should mark page as non-indexable with 404 status', () => {
      const r = analyze('<body>Not Found</body>', { status: 404 });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('HTTP 404');
    });

    it('should mark page as non-indexable with 500 status', () => {
      const r = analyze('<body>Server Error</body>', { status: 500 });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('HTTP 500');
    });

    it('should keep page indexable with 200 status', () => {
      const r = analyze('<body>Success</body>');
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });

    it('should keep page indexable with 301 redirect status', () => {
      const r = analyze('<body>Moved</body>', { status: 301, loadedUrl: 'https://example.com/new' });
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });
  });

  describe('Indexability: priority ordering', () => {
    it('should prioritize noindex meta over canonical mismatch', () => {
      const r = analyze(
        '<head><meta name="robots" content="noindex"><link rel="canonical" href="https://example.com/other"></head><body>Content</body>',
        { url: 'https://example.com/this' }
      );
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('noindex meta tag');
    });

    it('should prioritize X-Robots-Tag over status code', () => {
      const r = analyze('<body>Content</body>', { status: 404, headers: { 'x-robots-tag': 'noindex' } });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('X-Robots-Tag noindex');
    });

    it('should prioritize canonical mismatch over status code', () => {
      const r = analyze('<head><link rel="canonical" href="https://example.com/other"></head><body>Content</body>', {
        status: 404,
        url: 'https://example.com/this',
      });
      expect(r.isIndexable).toBe(false);
      expect(r.reasons[0]).toBe('canonical mismatch');
    });

    it('should check all conditions in order: noindex > X-Robots-Tag > canonical > status', () => {
      const r = analyze('<head><link rel="canonical" href="https://example.com/same"></head><body>Content</body>', {
        url: 'https://example.com/same',
      });
      expect(r.isIndexable).toBe(true);
      expect(r.reasons[0]).toBeUndefined();
    });
  });
});

describe('meta refresh extractor', () => {
  const metaRefresh = (html: string, url = 'https://example.com/dir/page') =>
    runExtractors({ $: cheerio.load(html), response: fakeResponse(200), url, finalUrl: url }).metaRefreshUrl;

  it("resolves content=\"0; URL='/next'\" to an absolute URL", () => {
    expect(metaRefresh(`<html><head><meta http-equiv="refresh" content="0; URL='/next'"></head></html>`))
      .toBe('https://example.com/next');
  });

  it('matches http-equiv case-insensitively and accepts unquoted, relative urls', () => {
    expect(metaRefresh(`<meta http-equiv="Refresh" content="5;url=other">`)).toBe('https://example.com/dir/other');
  });

  it('is null without a tag, or for a refresh with no url', () => {
    expect(metaRefresh('<html><head><title>x</title></head></html>')).toBeNull();
    expect(metaRefresh('<meta http-equiv="refresh" content="30">')).toBeNull();
  });

  it('ignores non-http(s) targets and strips credentials', () => {
    expect(metaRefresh(`<meta http-equiv="refresh" content="0; url=javascript:alert(1)">`)).toBeNull();
    expect(metaRefresh(`<meta http-equiv="refresh" content="0; url=mailto:a@example.com">`)).toBeNull();
    expect(metaRefresh(`<meta http-equiv="refresh" content="0; url=https://u:p@example.com/x">`)).toBe('https://example.com/x');
  });

  it('parses a huge content value with no separator quickly (no regex backtracking)', () => {
    const started = performance.now();
    expect(metaRefresh(`<meta http-equiv="refresh" content="${' '.repeat(50_000)}">`)).toBeNull();
    expect(metaRefresh(`<meta http-equiv="refresh" content="${'1'.repeat(25_000)}${' '.repeat(25_000)}x">`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('audit extraction', () => {
  it('counts titles, ignores svg titles, and flags a title outside head', () => {
    const { fields } = analyze('<html><head><title> A </title></head><body><svg><title>icon</title></svg><title>B</title></body></html>');
    expect(fields).toMatchObject({ title: 'A', titleCount: 2, titleOutsideHead: true });
  });
  it('reads descriptions case-insensitively with count and placement', () => {
    const { fields } = analyze('<head><meta name="Description" content=" d1 "></head><body><meta name="description" content="d2"></body>');
    expect(fields).toMatchObject({ metaDescription: 'd1', metaDescriptionCount: 2, metaDescriptionOutsideHead: true });
  });
  it('reads the first two H1s, the first H2, counts and the first heading level', () => {
    const { fields } = analyze('<body><h3>x</h3><h1>One</h1><h2>Sub</h2><h1>Two</h1><h2>S2</h2></body>');
    expect(fields).toMatchObject({ h1: 'One', h1Second: 'Two', h1Count: 2, h2: 'Sub', h2Count: 2, firstHeadingLevel: 3 });
  });
  it('lists every canonical in order, reads the Link header and flags one outside head', () => {
    const { fields } = analyze('<head><link rel="canonical" href="/a"></head><body><link rel="Canonical" href="https://example.com/b"></body>',
      { headers: { link: '<https://example.com/x,y>; rel="preload", </hdr>; rel="canonical"' } });
    expect(fields).toMatchObject({ canonicals: ['/a', 'https://example.com/b'], canonicalHeader: 'https://example.com/hdr',
      canonical: '/a', canonicalOutsideHead: true });
  });
  it('falls back to the header canonical, and survives a malformed Link header', () => {
    expect(analyze('<p>x</p>', { headers: { link: '</only>; rel=canonical' } }).fields.canonical).toBe('https://example.com/only');
    expect(analyze('<p>x</p>', { headers: { link: '<<<;;rel=' } }).fields.canonicalHeader).toBeNull();
  });
  it('stores the parsed directive set with bot buckets', () => {
    const { fields } = analyze('<meta name="robots" content="noarchive"><meta name="googlebot" content="nosnippet">',
      { headers: { 'x-robots-tag': 'bingbot: noindex' } });
    expect(fields.metaRobots).toBe('noarchive');
    expect(fields.directives).toMatchObject({ all: { noarchive: true }, googlebot: { nosnippet: true }, bingbot: { noindex: true } });
  });
  it('records security headers, mixed content, insecure forms, unsafe _blank and protocol-relative URLs', () => {
    const imgs = Array.from({ length: 25 }, (_, i) => `<img src="http://cdn.test/${i}.png">`).join('');
    const { fields } = analyze(`<body>${imgs}<script src="//cdn.test/a.js"></script>
      <form action="http://e.test/post"></form><form action="/ok"></form><form action="http://[bad"></form>
      <a href="https://other.test/" target="_BLANK">x</a><a href="https://other.test/" target="_blank" rel="noopener">y</a>
      <a href="/same" target="_blank">z</a></body>`, { headers: { 'strict-transport-security': 'max-age=1', 'x-frame-options': 'DENY' } });
    expect(fields.security).toEqual({ hsts: true, csp: false, xContentTypeOptions: false, xFrameOptions: true, referrerPolicy: false });
    expect(fields.mixedContent!.count).toBe(25);
    expect(fields.mixedContent!.urls).toHaveLength(20);
    expect(fields).toMatchObject({ insecureFormCount: 1, unsafeBlankCount: 1, protocolRelativeCount: 1 });
  });
  it('counts no mixed content on an http page, and every form there is insecure', () => {
    const { fields } = analyze('<img src="http://x/a.png"><form></form>', { url: 'http://example.com/' });
    expect(fields).toMatchObject({ mixedContent: { count: 0, urls: [] }, insecureFormCount: 1 });
  });
  it('handles 10,000 insecure resources quickly', () => {
    const html = '<body>' + '<img src="http://x/a.png">'.repeat(10_000) + '</body>';
    const t = performance.now();
    expect(analyze(html).fields.mixedContent!.count).toBe(10_000);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});

describe('audit extraction fixes', () => {
  it('does not count mailto/tel/javascript _blank links as unsafe', () => {
    const { fields } = analyze('<a href="mailto:a@b.test" target="_blank">m</a><a href="tel:123" target="_blank">t</a><a href="javascript:void(0)" target="_blank">j</a>');
    expect(fields.unsafeBlankCount).toBe(0);
  });
  it('falls back to the header canonical when the link href is empty', () => {
    const { fields } = analyze('<head><link rel="canonical" href=""></head>', { headers: { link: '</h>; rel="canonical"' } });
    expect(fields).toMatchObject({ canonical: 'https://example.com/h', canonicals: [''] });
  });
  it('parses a Link header full of < quickly and caps stored mixed-content URLs', () => {
    const t = performance.now();
    expect(analyze('<p>x</p>', { headers: { link: '<'.repeat(100_000) } }).fields.canonicalHeader).toBeNull();
    expect(performance.now() - t).toBeLessThan(500);
    const { fields } = analyze(`<img src="http://x/${'a'.repeat(5000)}">`);
    expect(fields.mixedContent!.urls[0]).toHaveLength(2048);
  });
});

describe('content extractor', () => {
  const page = (nav: string, main: string) => `<html><body><nav>${nav}</nav><main>${main}</main><footer>${nav} footer</footer><script>var x = 1;</script></body></html>`;
  const body = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');

  it('ignores nav, footer and scripts', () => {
    const a = analyze(page('Home About', body)).fields;
    const b = analyze(page('Shop Contact Blog', body)).fields;
    expect(a.contentHash).toMatch(/^[0-9a-f]{32}$/);
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.contentMinhash).toEqual(b.contentMinhash);
    expect(analyze(page('Home', `${body} more`)).fields.contentHash).not.toBe(a.contentHash);
  });

  it('flags lorem ipsum', () => {
    expect(analyze(page('', 'Lorem Ipsum dolor sit amet')).fields.loremIpsum).toBe(true);
    expect(analyze(page('', body)).fields.loremIpsum).toBe(false);
  });

  it('gives null hash and signature for an empty body', () => {
    const f = analyze('<html><body><nav>menu</nav></body></html>').fields;
    expect(f.contentHash).toBeNull();
    expect(f.contentMinhash).toBeNull();
  });
});

describe('social extractor', () => {
  const head = (tags: string) => `<html><head>${tags}</head><body>x</body></html>`;

  it('reads Open Graph and X tags, first of each, trimmed, URLs resolved', () => {
    const f = analyze(head(
      '<meta property="og:title" content=" Shared title "><meta property="og:title" content="second">' +
      '<meta property="og:description" content="Desc"><meta property="og:image" content="/img/a.png">' +
      '<meta property="og:url" content="//example.com/page#top"><meta property="og:type" content="article">' +
      '<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="TT">' +
      '<meta name="twitter:description" content="TD"><meta name="twitter:image" content="https://cdn.example.com/t.png">',
    ), { url: 'https://example.com/dir/page' }).fields;
    expect(f.social).toEqual({
      ogTitle: 'Shared title', ogDescription: 'Desc', ogImage: 'https://example.com/img/a.png', ogUrl: 'https://example.com/page#top',
      ogType: 'article', twitterCard: 'summary_large_image', twitterTitle: 'TT', twitterDescription: 'TD',
      twitterImage: 'https://cdn.example.com/t.png',
    });
  });

  it('accepts og: tags written with name= and twitter: tags written with property=', () => {
    const f = analyze(head('<meta name="og:title" content="A"><meta property="twitter:card" content="summary">')).fields;
    expect(f.social).toMatchObject({ ogTitle: 'A', twitterCard: 'summary' });
  });

  it('gives empty strings for missing tags and caps long values at 500 characters', () => {
    const f = analyze(head(`<meta property="og:description" content="${'d'.repeat(900)}">`)).fields;
    expect(f.social!.ogTitle).toBe('');
    expect(f.social!.ogImage).toBe('');
    expect(f.social!.ogDescription).toHaveLength(500);
  });
});

describe('uncrawlable links extractor', () => {
  const body = (html: string) => analyze(`<html><body>${html}</body></html>`).fields.uncrawlableLinks;

  it('counts <a> without href, javascript: links and onclick navigation', () => {
    const u = body(
      '<a>Shop</a><a href="javascript:void(0)">Menu</a><a href=" JavaScript:go()">Go</a>' +
      '<span onclick="location.href=\'/p\'">P</span><div onclick="window.open(\'/q\')">Q</div><button onclick="router.navigate(\'/r\')">R</button>',
    );
    expect(u!.count).toBe(6);
    expect(u!.samples[0]).toBe('<a>Shop</a>');
  });

  it('ignores named anchors, real links and onclick handlers that do not navigate', () => {
    expect(body('<a name="top"></a><a id="s1"></a><a href="/x">x</a><a href="#">top</a><span onclick="toggle()">t</span>')).toEqual({ count: 0, samples: [] });
  });

  it('counts an <a> without href that has an onclick or a role even with a name', () => {
    expect(body('<a name="x" onclick="go()">x</a><a id="y" role="link">y</a>')!.count).toBe(2);
  });

  it('keeps 5 samples of at most 200 characters', () => {
    const u = body(Array.from({ length: 8 }, (_, i) => `<a class="${'c'.repeat(300)}">${i}</a>`).join(''));
    expect(u!.count).toBe(8);
    expect(u!.samples).toHaveLength(5);
    expect(u!.samples.every((s) => s.length === 200)).toBe(true);
  });
});

describe('hreflang extractor', () => {
  it('reads HTML alternates and Link header entries, resolved, with codes trimmed', () => {
    const f = analyze(
      '<html><head><link rel="alternate" hreflang=" en-GB " href="/en/"><link rel="alternate" hreflang="x-default" href="https://example.com/">' +
      '<link rel="alternate" href="/no-lang"><link rel="alternate stylesheet" hreflang="de" href="/de/"></head><body></body></html>',
      { url: 'https://example.com/page', headers: { link: '<https://example.com/fr/>; rel="alternate"; hreflang="fr", <https://example.com/c>; rel=canonical' } },
    ).fields;
    expect(f.hreflang).toEqual([
      { code: 'en-GB', url: 'https://example.com/en/', source: 'html' },
      { code: 'x-default', url: 'https://example.com/', source: 'html' },
      { code: 'de', url: 'https://example.com/de/', source: 'html' },
      { code: 'fr', url: 'https://example.com/fr/', source: 'header' },
    ]);
  });

  it('drops non-http targets and keeps at most 500 entries', () => {
    const many = Array.from({ length: 520 }, (_, i) => `<link rel="alternate" hreflang="en" href="/p${i}">`).join('');
    const f = analyze(`<html><head><link rel="alternate" hreflang="fr" href="mailto:x@y.z">${many}</head></html>`).fields;
    expect(f.hreflang).toHaveLength(500);
    expect(f.hreflang![0]!.url).toBe('https://example.com/p0');
  });

  it('gives an empty list for a page without alternates', () => {
    expect(analyze('<html><head></head><body></body></html>').fields.hreflang).toEqual([]);
  });
});

describe('validHreflangCode', () => {
  it.each([
    ['en', true], ['EN-gb', true], ['x-default', true], ['X-Default', true], ['zh-Hant', true], ['zh-Hant-TW', true],
    ['pt-BR', true], ['en_GB', false], ['eng', false], ['en-UK', false], ['xx', false], ['en-GBR', false], ['', false], ['zh-Han', false],
  ])('%s → %s', (code, valid) => {
    expect(validHreflangCode(code)).toBe(valid);
  });
});

describe('structured data extractor', () => {
  const ld = (json: string, type = 'application/ld+json') => `<script type="${type}">${json}</script>`;
  const sd = (head: string, body = '') => analyze(`<html><head>${head}</head><body>${body}</body></html>`).fields.structured;

  it('collects @type from top-level objects, arrays, @graph and type arrays, then Microdata itemtypes', () => {
    const s = sd(
      ld('{"@context":"https://schema.org","@type":"Article","author":{"@type":"Person"}}') +
      ld('[{"@type":"BreadcrumbList"},{"@type":["Product","Thing"]}]', 'Application/LD+JSON; charset=utf-8') +
      ld('{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},{"@type":"Article"}]}'),
      '<div itemscope itemtype="https://schema.org/Recipe"><span itemscope itemtype="http://schema.org/NutritionInformation"></span></div>',
    );
    expect(s).toEqual({
      types: ['Article', 'BreadcrumbList', 'Product', 'Thing', 'WebSite', 'Recipe', 'NutritionInformation'],
      jsonLdBlocks: 3, errors: [], microdata: 2,
    });
  });

  it('reports blocks that fail to parse or have no @type, numbered from 1', () => {
    const s = sd(ld('{"@type":"Article",}') + ld('{"name":"x"}') + ld('{"@type":"Event"}'));
    expect(s!.types).toEqual(['Event']);
    expect(s!.jsonLdBlocks).toBe(3);
    expect(s!.errors).toHaveLength(2);
    expect(s!.errors[0]).toMatch(/^block 1: /);
    expect(s!.errors[1]).toBe('block 2: no @type');
  });

  it('skips blocks over 1 MB, and caps errors at 5 and types at 50', () => {
    expect(sd(ld(`{"@type":"Big","x":"${'a'.repeat(1_100_000)}"}`))!.errors).toEqual(['block 1: over 1 MB']);
    const broken = Array.from({ length: 8 }, () => ld('{')).join('');
    expect(sd(broken)!.errors).toHaveLength(5);
    const many = ld(`[${Array.from({ length: 60 }, (_, i) => `{"@type":"T${i}"}`).join(',')}]`);
    expect(sd(many)!.types).toHaveLength(50);
  });

  it('gives empty results for a page without structured data', () => {
    expect(sd('')).toEqual({ types: [], jsonLdBlocks: 0, errors: [], microdata: 0 });
  });
});
