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
