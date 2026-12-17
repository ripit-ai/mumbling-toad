import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { extractLinks, MAX_LINK_URL_LENGTH, MAX_LINKS_PER_PAGE } from './links.js';

const PAGE = 'https://example.com/dir/page.html';

function links(body: string, head = '', finalUrl = PAGE) {
  const html = `<html><head>${head}</head><body>${body}</body></html>`;
  return extractLinks({ $: cheerio.load(html), response: new Response(null), url: finalUrl, finalUrl });
}

describe('extractLinks', () => {
  it('resolves relative and absolute hrefs against the final URL', () => {
    const out = links('<a href="other.html">o</a><a href="/root">r</a><a href="https://ext.test/x">e</a>');
    expect(out.map((l) => l.url)).toEqual([
      'https://example.com/dir/other.html',
      'https://example.com/root',
      'https://ext.test/x',
    ]);
    expect(out.every((l) => l.type === 'hyperlink')).toBe(true);
  });

  it('resolves against <base href>, itself resolved against the final URL', () => {
    const out = links('<a href="x">x</a><a href="/abs">a</a>', '<base href="/sub/">');
    expect(out.map((l) => l.url)).toEqual(['https://example.com/sub/x', 'https://example.com/abs']);
  });

  it('strips the fragment', () => {
    expect(links('<a href="/p#section">p</a>')[0]!.url).toBe('https://example.com/p');
  });

  it('skips mailto:, javascript:, tel:, data: and #-only hrefs', () => {
    const out = links(
      '<a href="mailto:a@b.c">m</a><a href="javascript:void(0)">j</a><a href=" JavaScript:x">J</a>' +
        '<a href="tel:123">t</a><a href="data:text/html,hi">d</a><a href="#top">t</a><a href="/ok">ok</a>',
    );
    expect(out.map((l) => l.url)).toEqual(['https://example.com/ok']);
  });

  it('skips unparseable hrefs, non-http schemes and drops credentials', () => {
    const out = links('<a href="http://[bad">b</a><a href="ftp://example.com/f">f</a><a href="https://u:p@example.com/c">c</a>');
    expect(out.map((l) => l.url)).toEqual(['https://example.com/c']);
  });

  it('collapses whitespace in the anchor and uses img alt for an image-only link', () => {
    const out = links('<a href="/a">  Hello \n\t world </a><a href="/img"><img src="x.png" alt="Logo  text"></a>');
    expect(out[0]!.anchor).toBe('Hello world');
    expect(out[1]!.anchor).toBe('Logo text');
  });

  it('truncates the anchor to 500 characters', () => {
    expect(links(`<a href="/a">${'x'.repeat(800)}</a>`)[0]!.anchor).toHaveLength(500);
  });

  it('sets nofollow from rel', () => {
    const out = links('<a href="/a" rel="nofollow ugc">a</a><a href="/b" rel="noopener">b</a><a href="/c" rel="NoFollow">c</a>');
    expect(out.map((l) => [l.rel, l.nofollow])).toEqual([
      ['nofollow ugc', true],
      ['noopener', false],
      ['NoFollow', true],
    ]);
  });

  it('gives a canonical link the type canonical', () => {
    const out = links('<a href="/a">a</a>', '<link rel="canonical" href="https://example.com/canon">');
    expect(out[0]).toMatchObject({ url: 'https://example.com/canon', type: 'canonical', anchor: '', rel: 'canonical' });
    expect(out[1]).toMatchObject({ url: 'https://example.com/a', type: 'hyperlink' });
  });

  it('numbers positions in document order from 0', () => {
    const out = links('<a href="/1">1</a><a href="mailto:x@y.z">m</a><a href="/2">2</a><a href="/3">3</a>');
    expect(out.map((l) => l.position)).toEqual([0, 1, 2]);
  });
});

describe('extractLinks resource caps (S4)', () => {
  it('keeps at most MAX_LINKS_PER_PAGE (10,000) links, in document order', () => {
    expect(MAX_LINKS_PER_PAGE).toBe(10_000);
    const out = links(Array.from({ length: 10_050 }, (_, i) => `<a href="/p${i}">x</a>`).join(''));
    expect(out).toHaveLength(10_000);
    expect(out[0]!.url).toBe('https://example.com/p0');
    expect(out[9_999]!.url).toBe('https://example.com/p9999');
  });

  it('ignores a resolved URL longer than MAX_LINK_URL_LENGTH (8192)', () => {
    expect(MAX_LINK_URL_LENGTH).toBe(8192);
    const out = links(`<a href="/${'x'.repeat(8200)}">long</a><a href="/ok">ok</a>`);
    expect(out.map((l) => l.url)).toEqual(['https://example.com/ok']);
  });

  it('ignores an oversized <base href> and resolves against the final URL', () => {
    const out = links('<a href="x">x</a>', `<base href="https://example.com/${'b'.repeat(8200)}/">`);
    expect(out.map((l) => l.url)).toEqual(['https://example.com/dir/x']);
  });
});
