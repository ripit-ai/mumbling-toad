import type { Extractor } from './index.js';

export const directivesExtractor: Extractor<{ metaRobots: string; xRobotsTag: string }> = {
  id: 'directives',
  extract: ({ $, response, robotsToken }) => {
    // Meta tags that apply to us: `robots`, and the one named after our robots.txt token.
    const names = new Set(['robots']);
    if (robotsToken?.trim()) names.add(robotsToken.trim().toLowerCase());
    const contents = $('meta[name]')
      .toArray()
      .filter((el) => names.has(($(el).attr('name') ?? '').trim().toLowerCase()))
      .map((el) => ($(el).attr('content') ?? '').trim())
      .filter(Boolean);
    return {
      metaRobots: contents.join(', ').toLowerCase(),
      // Headers.get() joins repeated headers with ", ".
      xRobotsTag: (response.headers.get('x-robots-tag') || '').toLowerCase(),
    };
  },
};
