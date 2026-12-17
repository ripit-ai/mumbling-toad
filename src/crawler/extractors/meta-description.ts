import type { Extractor } from './index.js';

export const metaDescriptionExtractor: Extractor<{ metaDescription: string }> = {
  id: 'meta-description',
  extract: ({ $ }) => ({
    metaDescription: $('meta[name="description"]').attr('content')?.trim() || '',
  }),
};
