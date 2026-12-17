import type { Extractor } from './index.js';

export const headingsExtractor: Extractor<{ h1: string }> = {
  id: 'headings',
  extract: ({ $ }) => ({ h1: $('h1').first().text().trim() || '' }),
};
