import type { Extractor } from './index.js';

export const headingsExtractor: Extractor<{
  h1: string;
  h1Count: number;
  h1Second: string;
  h2: string;
  h2Count: number;
  firstHeadingLevel: number | null;
}> = {
  id: 'headings',
  extract: ({ $ }) => {
    const h1s = $('h1');
    const h2s = $('h2');
    const first = $('h1,h2,h3,h4,h5,h6').first();
    const tag = first.length ? first.prop('tagName') : undefined;
    return {
      h1: h1s.first().text().trim() || '',
      h1Count: h1s.length,
      h1Second: h1s.length > 1 ? h1s.eq(1).text().trim() : '',
      h2: h2s.first().text().trim() || '',
      h2Count: h2s.length,
      firstHeadingLevel: typeof tag === 'string' ? Number(tag.slice(1)) : null,
    };
  },
};
