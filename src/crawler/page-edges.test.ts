import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { ExtractedLink } from './extractors/links.js';
import { htmlPageEdges } from './page-edges.js';
import { createScope } from './scope.js';

const scope = createScope('https://e.com/', DEFAULT_CRAWL_OPTIONS, null);
const link = (url: string, position: number, type: ExtractedLink['type'] = 'hyperlink'): ExtractedLink =>
  ({ url, type, anchor: 'a', rel: '', nofollow: false, position });
const none = { canonicalHeader: null, hreflang: null, redirect: null, scope };

describe('htmlPageEdges', () => {
  it('lists links, canonical header, hreflang and redirect in order, marking what is internal', () => {
    const edges = htmlPageEdges({
      links: [link('https://www.e.com/a', 0), link('https://other.test/', 1)],
      canonicalHeader: 'https://e.com/canonical',
      hreflang: [{ code: 'de', url: 'https://e.de/', source: 'header' }],
      redirect: { url: 'https://e.com/next', type: 'meta-refresh' },
      scope,
    });
    expect(edges.map((e) => [e.type, e.toUrl, e.isInternal, e.position, e.anchor, e.rel])).toEqual([
      ['hyperlink', 'https://www.e.com/a', true, 0, 'a', ''],
      ['hyperlink', 'https://other.test/', false, 1, 'a', ''],
      ['canonical', 'https://e.com/canonical', true, 2, '', 'canonical'],
      ['hreflang', 'https://e.de/', false, 3, 'de', 'header'],
      ['meta-refresh', 'https://e.com/next', true, 4, '', ''],
    ]);
  });

  it('does not repeat a canonical the HTML also names, but keeps a hyperlink to it apart', () => {
    const url = 'https://e.com/c';
    expect(htmlPageEdges({ ...none, links: [link(url, 0, 'canonical')], canonicalHeader: url })).toHaveLength(1);
    expect(htmlPageEdges({ ...none, links: [link(url, 0)], canonicalHeader: url }).map((e) => e.type)).toEqual(['hyperlink', 'canonical']);
  });

  it('names a script redirect as such', () => {
    expect(htmlPageEdges({ ...none, links: [], redirect: { url: 'https://e.com/x', type: 'javascript' } }).map((e) => e.type)).toEqual(['javascript-redirect']);
  });
});
