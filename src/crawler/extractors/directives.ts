import { parseDirectives } from '../robots-directives.js';
import type { StoredDirectives } from '../types.js';
import type { Extractor } from './index.js';

export const directivesExtractor: Extractor<{ metaRobots: string; xRobotsTag: string; directives: StoredDirectives }> = {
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
    const botContent = (bot: string) =>
      $('meta[name]')
        .toArray()
        .filter((el) => ($(el).attr('name') ?? '').trim().toLowerCase() === bot)
        .map((el) => ($(el).attr('content') ?? '').trim())
        .filter(Boolean)
        .join(', ');
    const metaRobots = contents.join(', ').toLowerCase();
    // Headers.get() joins repeated headers with ", ".
    const xRobotsTag = (response.headers.get('x-robots-tag') || '').toLowerCase();
    return {
      metaRobots,
      xRobotsTag,
      directives: parseDirectives({
        metaRobots,
        xRobotsTag,
        token: robotsToken ?? '',
        metaGooglebot: botContent('googlebot'),
        metaBingbot: botContent('bingbot'),
      }),
    };
  },
};
