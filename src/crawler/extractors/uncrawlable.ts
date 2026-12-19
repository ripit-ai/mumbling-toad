import type { UncrawlableLinks } from '../types.js';
import type { Extractor } from './index.js';

/** Samples kept per page, and each sample's length cap. */
export const UNCRAWLABLE_SAMPLES = 5;
const MAX_SAMPLE = 200;

/** An onclick that navigates: assigns or calls location, opens a window, or calls a router's navigate(). */
const NAVIGATES = /\blocation\b|\bwindow\.open\s*\(|\bnavigate\s*\(/;
const JAVASCRIPT = /^\s*javascript:/i;

/**
 * Link-like elements a crawler can't follow, in document order: `<a>` without href (unless it is only a named
 * anchor: name or id, no onclick, no role), `<a href="javascript:…">`, and any other element whose onclick
 * navigates. The first UNCRAWLABLE_SAMPLES are kept as outer HTML cut to MAX_SAMPLE characters.
 */
export const uncrawlableExtractor: Extractor<{ uncrawlableLinks: UncrawlableLinks }> = {
  id: 'uncrawlable',
  extract: ({ $ }) => {
    const out: UncrawlableLinks = { count: 0, samples: [] };
    for (const el of $('a, [onclick]').toArray()) {
      const node = $(el);
      const onclick = node.attr('onclick');
      let uncrawlable: boolean;
      if (el.tagName.toLowerCase() === 'a') {
        const href = node.attr('href');
        if (href === undefined) {
          const namedAnchor = (node.attr('name') !== undefined || node.attr('id') !== undefined) && onclick === undefined && node.attr('role') === undefined;
          uncrawlable = !namedAnchor;
        } else {
          uncrawlable = JAVASCRIPT.test(href);
        }
      } else {
        uncrawlable = onclick !== undefined && NAVIGATES.test(onclick);
      }
      if (!uncrawlable) continue;
      out.count++;
      if (out.samples.length < UNCRAWLABLE_SAMPLES) out.samples.push($.html(el).replace(/\s+/g, ' ').slice(0, MAX_SAMPLE));
    }
    return { uncrawlableLinks: out };
  },
};
