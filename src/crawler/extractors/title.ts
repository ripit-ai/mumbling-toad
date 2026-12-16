import type { Extractor } from './index.js';

export const titleExtractor: Extractor<{ title: string }> = {
  id: 'title',
  extract: ({ $ }) => ({ title: $('title').text().trim() || '' }),
};
