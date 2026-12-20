import { describe, expect, it } from 'vitest';
import { makePage } from '../test-support/pages.js';
import { buildFields } from './page-detail.js';
import { formatCellText } from './table-window.js';

describe('sitemap membership in the page views', () => {
  it('lists the sitemaps that list the page in its detail', () => {
    const field = (sitemaps?: string[]) => buildFields(makePage('https://e.com/a'), undefined, sitemaps).filter((f, i, all) => {
      const at = all.findIndex((x) => x.label === 'In Sitemap');
      return at >= 0 && i >= at && (i === at || f.label === '');
    });
    expect(field([])).toEqual([{ label: 'In Sitemap', value: 'No' }]);
    expect(field(['https://e.com/a.xml', 'https://e.com/b\u001b.xml'])).toEqual([
      { label: 'In Sitemap', value: 'https://e.com/a.xml' },
      { label: '', value: 'https://e.com/b\ufffd.xml' },
    ]);
    // Not known (no sitemaps read for the detail): no line at all.
    expect(field(undefined)).toEqual([]);
  });

  it('shows the Sitemap column as Yes, Yes (n) or No', () => {
    expect(formatCellText(makePage('https://e.com/a', { inSitemap: 0 }), 'inSitemap', 10)).toBe('No');
    expect(formatCellText(makePage('https://e.com/a', { inSitemap: 1 }), 'inSitemap', 10)).toBe('Yes');
    expect(formatCellText(makePage('https://e.com/a', { inSitemap: 3 }), 'inSitemap', 10)).toBe('Yes (3)');
  });
});

describe('fetch measurements in the page detail', () => {
    const after = (over: Parameters<typeof makePage>[1]) => {
        const fields = buildFields(makePage('https://e.com/', over));
        return fields.slice(fields.findIndex((f) => f.label === 'Response Time') + 1).slice(0, 2);
    };

    it('lists time to first byte and HTML size after the response time', () => {
        expect(after({ ttfbMs: 120, htmlBytes: 4096 })).toEqual([
            { label: 'Time to First Byte', value: '120ms' },
            { label: 'HTML Size', value: '4.0 KB' },
        ]);
    });

    it('shows a dash for values that were not recorded', () => {
        expect(after({ ttfbMs: null, htmlBytes: null }).map((f) => f.value)).toEqual(['—', '—']);
    });
});

describe('custom values in the page detail', () => {
    it('lists each custom value after the fields, under a Custom heading', () => {
        const fields = buildFields(makePage('https://e.com/', { custom: { GTM: 1, Price: '$9', Empty: '' } }));
        const at = fields.findIndex((f) => f.label === 'Custom');
        expect(at).toBeGreaterThan(0);
        expect(fields.slice(at + 1)).toEqual([
            { label: '  GTM', value: '1' },
            { label: '  Price', value: '$9' },
            { label: '  Empty', value: '(none)' },
        ]);
    });

    it('has no Custom heading without custom values', () => {
        expect(buildFields(makePage('https://e.com/')).some((f) => f.label === 'Custom')).toBe(false);
    });
});

describe('social tags in the page detail', () => {
    it('lists the tags that are set under a Social heading', () => {
        const social = {
            ogTitle: 'T', ogDescription: '', ogImage: 'https://e.com/i.png', ogUrl: '', ogType: '',
            twitterCard: 'summary', twitterTitle: '', twitterDescription: '', twitterImage: '',
        };
        const fields = buildFields(makePage('https://e.com/', { social }));
        const at = fields.findIndex((f) => f.label === 'Social');
        expect(fields.slice(at, at + 4)).toEqual([
            { label: 'Social', value: '' },
            { label: '  og:title', value: 'T' },
            { label: '  og:image', value: 'https://e.com/i.png' },
            { label: '  twitter:card', value: 'summary' },
        ]);
    });

    it('says (none) when the page has no social tags, and has no heading for non-HTML rows', () => {
        const empty = { ogTitle: '', ogDescription: '', ogImage: '', ogUrl: '', ogType: '', twitterCard: '', twitterTitle: '', twitterDescription: '', twitterImage: '' };
        const fields = buildFields(makePage('https://e.com/', { social: empty }));
        expect(fields[fields.findIndex((f) => f.label === 'Social')]).toEqual({ label: 'Social', value: '(none)' });
        expect(buildFields(makePage('https://e.com/')).some((f) => f.label === 'Social')).toBe(false);
    });
});

describe('uncrawlable links in the page detail', () => {
    it('lists the count and samples', () => {
        const fields = buildFields(makePage('https://e.com/', { uncrawlableLinks: { count: 7, samples: ['<a>Shop</a>', '<span onclick="location=1">x</span>'] } }));
        const at = fields.findIndex((f) => f.label === 'Uncrawlable Links');
        expect(fields.slice(at, at + 3)).toEqual([
            { label: 'Uncrawlable Links', value: '7', color: 'yellow' },
            { label: '', value: '<a>Shop</a>' },
            { label: '', value: '<span onclick="location=1">x</span>' },
        ]);
        expect(buildFields(makePage('https://e.com/', { uncrawlableLinks: { count: 0, samples: [] } })).some((f) => f.label === 'Uncrawlable Links')).toBe(false);
    });
});

describe('structured data in the page detail', () => {
    it('lists the types and errors', () => {
        const fields = buildFields(makePage('https://e.com/', { structured: { types: ['Article', 'Person'], jsonLdBlocks: 2, errors: ['block 2: no @type'], microdata: 0 } }));
        const at = fields.findIndex((f) => f.label === 'Structured Data');
        expect(fields.slice(at, at + 2)).toEqual([
            { label: 'Structured Data', value: 'Article, Person' },
            { label: '', value: 'block 2: no @type', color: 'red' },
        ]);
        expect(buildFields(makePage('https://e.com/', { structured: { types: [], jsonLdBlocks: 0, errors: [], microdata: 0 } }))
            .find((f) => f.label === 'Structured Data')).toEqual({ label: 'Structured Data', value: '(none)' });
        expect(buildFields(makePage('https://e.com/')).some((f) => f.label === 'Structured Data')).toBe(false);
    });
});

describe('spelling in the page detail', () => {
    const spelling = (result: NonNullable<ReturnType<typeof makePage>['spelling']>) => {
        const fields = buildFields(makePage('https://e.com/', { spelling: result }));
        const at = fields.findIndex((f) => f.label === 'Spelling');
        return fields.slice(at, at + 1 + result.words.length + (result.total > result.words.length ? 1 : 0));
    };
    it('lists the words with their corrections, or says why there are none', () => {
        expect(spelling({ language: 'en', total: 3, words: [{ word: 'recieve', count: 2, suggestion: 'receive' }, { word: 'xqzy', count: 1, suggestion: null }] })).toEqual([
            { label: 'Spelling', value: '3 possible mistakes (en)', color: 'yellow' },
            { label: '', value: 'recieve → receive (2×)' },
            { label: '', value: 'xqzy' },
            { label: '', value: '… 1 more' },
        ]);
        expect(spelling({ language: 'en', total: 0, words: [] })[0]!.value).toBe('No mistakes found (en)');
        expect(spelling({ language: 'fr', total: 0, words: [], skipped: 'no-dictionary' })[0]!.value).toBe('Not checked: no dictionary for fr');
        expect(spelling({ language: 'en', total: 0, words: [], skipped: 'other-language' })[0]!.value).toBe('Not checked: the text doesn’t seem to be in the page’s language (en)');
        expect(buildFields(makePage('https://e.com/')).some((f) => f.label === 'Spelling')).toBe(false);
    });
});

describe('accessibility in the page detail', () => {
    it('lists each rule the page breaks, and says what was checked', () => {
        const accessibility = { engine: 'axe' as const, violations: [{ rule: 'link-name', count: 2, samples: ['<a href="/x">', '<a href="/y">'] }] };
        const fields = buildFields(makePage('https://e.com/', { accessibility }));
        const at = fields.findIndex((f) => f.label === 'Accessibility');
        expect(fields.slice(at, at + 4)).toEqual([
            { label: 'Accessibility', value: '1 problem (axe-core)', color: 'yellow' },
            { label: '', value: 'Links must have discernible text: 2 elements' },
            { label: '', value: '  <a href="/x">' },
            { label: '', value: '  <a href="/y">' },
        ]);
        const none = (engine: 'axe' | 'html') => buildFields(makePage('https://e.com/', { accessibility: { engine, violations: [] } })).find((f) => f.label === 'Accessibility')?.value;
        expect([none('axe'), none('html')]).toEqual(['No problems (axe-core)', 'No problems (HTML checks only)']);
        expect(buildFields(makePage('https://e.com/')).some((f) => f.label === 'Accessibility')).toBe(false);
    });
});
