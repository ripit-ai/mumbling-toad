import type { Extractor } from './index.js';

export const metaDescriptionExtractor: Extractor<{
  metaDescription: string;
  metaDescriptionCount: number;
  metaDescriptionOutsideHead: boolean;
}> = {
  id: 'meta-description',
  extract: ({ $ }) => {
    const metas = $('meta[name]')
      .toArray()
      .filter((el) => ($(el).attr('name') ?? '').trim().toLowerCase() === 'description');
    return {
      metaDescription: metas.length ? ($(metas[0]).attr('content') ?? '').trim() : '',
      metaDescriptionCount: metas.length,
      metaDescriptionOutsideHead: metas.some((el) => $(el).closest('head').length === 0),
    };
  },
};
