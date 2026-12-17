import type { Extractor } from './index.js';

export const titleExtractor: Extractor<{ title: string; titleCount: number; titleOutsideHead: boolean }> = {
  id: 'title',
  extract: ({ $ }) => {
    // SVG <title> elements describe graphics, not the page.
    const titles = $('title').toArray().filter((el) => $(el).closest('svg').length === 0);
    return {
      title: titles.length ? $(titles[0]).text().trim() : '',
      titleCount: titles.length,
      titleOutsideHead: titles.some((el) => $(el).closest('head').length === 0),
    };
  },
};
