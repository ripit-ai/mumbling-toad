import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { extractImages, MAX_IMAGES_PER_PAGE } from './images.js';
import { MAX_LINK_URL_LENGTH } from './links.js';

const PAGE = 'https://example.com/dir/page.html';

function images(body: string, head = '') {
  const html = `<html><head>${head}</head><body>${body}</body></html>`;
  return extractImages({ $: cheerio.load(html), response: new Response(null), url: PAGE, finalUrl: PAGE });
}

describe('extractImages', () => {
  it('records each <img src> in document order with its alt and dimension attributes', () => {
    expect(images('<img src="a.png" alt="A cat" width="10" height="20"><img src="/b.jpg"><img src="c.gif" alt="" height="5">')).toEqual([
      { url: 'https://example.com/dir/a.png', alt: 'A cat', hasWidth: true, hasHeight: true, position: 0 },
      { url: 'https://example.com/b.jpg', alt: null, hasWidth: false, hasHeight: false, position: 1 },
      { url: 'https://example.com/dir/c.gif', alt: '', hasWidth: false, hasHeight: true, position: 2 },
    ]);
  });

  it('collapses whitespace in alt text, so a blank alt reads as empty', () => {
    expect(images('<img src="a.png" alt="  A \n  cat  "><img src="b.png" alt="   ">').map((i) => i.alt)).toEqual(['A cat', '']);
  });

  it('resolves against <base href> and keeps only http(s) URLs, without fragment', () => {
    expect(images('<img src="x.png#f"><img src="data:image/png;base64,AAAA"><img src=""><img><img src="ftp://h/x.png">', '<base href="/sub/">')
      .map((i) => i.url)).toEqual(['https://example.com/sub/x.png']);
  });

  it('caps the alt text kept at 500 characters', () => {
    expect(images(`<img src="a.png" alt="${'x'.repeat(800)}">`)[0]!.alt).toHaveLength(500);
  });

  it('keeps at most MAX_IMAGES_PER_PAGE images and skips URLs longer than MAX_LINK_URL_LENGTH', () => {
    const many = Array.from({ length: MAX_IMAGES_PER_PAGE + 5 }, (_, i) => `<img src="/i${i}.png">`).join('');
    expect(images(many)).toHaveLength(MAX_IMAGES_PER_PAGE);
    expect(images(`<img src="/${'a'.repeat(MAX_LINK_URL_LENGTH)}.png"><img src="/ok.png">`).map((i) => i.url))
      .toEqual(['https://example.com/ok.png']);
  });

  it('numbers positions among the images kept', () => {
    expect(images('<img src="data:x"><img src="/a.png"><img src="/b.png">').map((i) => i.position)).toEqual([0, 1]);
  });
});
