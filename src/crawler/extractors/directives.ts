import type { Extractor } from './index.js';

export const directivesExtractor: Extractor<{ metaRobots: string; xRobotsTag: string }> = {
  id: 'directives',
  extract: ({ $, response }) => ({
    metaRobots: $('meta[name="robots"]').attr('content')?.toLowerCase() || '',
    // Headers.get() joins repeated headers with ", ".
    xRobotsTag: (response.headers.get('x-robots-tag') || '').toLowerCase(),
  }),
};
