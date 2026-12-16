import type { Extractor } from './index.js';

export const wordCountExtractor: Extractor<{ wordCount: number }> = {
  id: 'word-count',
  extract: ({ $ }) => {
    const bodyText = $('body').text() || '';
    const wordCount = bodyText
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter((word: string) => word.length > 0).length;
    return { wordCount };
  },
};
