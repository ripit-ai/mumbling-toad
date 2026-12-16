import type { Extractor } from './index.js';

export const canonicalExtractor: Extractor<{ canonical: string }> = {
  id: 'canonical',
  extract: ({ $ }) => ({ canonical: $('link[rel="canonical"]').attr('href') || '' }),
};
