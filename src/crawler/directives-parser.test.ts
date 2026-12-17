import { describe, expect, it } from 'vitest';
import type { DirectiveSet } from './types.js';
import { emptyDirectiveSet, parseDirectives, parseRobotsDirectives } from './robots-directives.js';

const T = 'MumblingToad';
const set = (o: Partial<DirectiveSet>) => ({ ...emptyDirectiveSet(), ...o });

describe('parseDirectives', () => {
  it('reads every boolean directive and none', () => {
    const out = parseDirectives({ metaRobots: 'none, noarchive nosnippet;noimageindex, notranslate', xRobotsTag: '', token: T });
    expect(out.all).toEqual(
      set({ none: true, noindex: true, nofollow: true, noarchive: true, nosnippet: true, noimageindex: true, notranslate: true }),
    );
  });

  it('reads value directives, including a date with commas', () => {
    const out = parseDirectives({
      metaRobots: '',
      xRobotsTag:
        'max-snippet: 20, max-image-preview:large, max-video-preview:-1, unavailable_after: Wed, 25 Jun 2026 15:00:00 PST, noindex',
      token: T,
    });
    expect(out.all).toEqual(
      set({ maxSnippet: 20, maxImagePreview: 'large', maxVideoPreview: -1, unavailableAfter: 'wed, 25 jun 2026 15:00:00 pst', noindex: true }),
    );
  });

  it('files bot-specific values per bot and drops other bots', () => {
    const out = parseDirectives({
      metaRobots: '',
      metaGooglebot: 'nosnippet',
      xRobotsTag: 'googlebot: noindex, bingbot: noarchive, otherbot: nofollow',
      token: T,
    });
    expect(out.all).toEqual(set({}));
    expect(out.googlebot).toEqual(set({ nosnippet: true, noindex: true }));
    expect(out.bingbot).toEqual(set({ noarchive: true }));
  });

  it('omits bot buckets with nothing in them', () => {
    expect(Object.keys(parseDirectives({ metaRobots: 'noindex', xRobotsTag: '', token: T }))).toEqual(['all']);
  });

  it('token-prefixed X-Robots-Tag goes to all', () => {
    expect(parseDirectives({ metaRobots: '', xRobotsTag: 'mumblingtoad: noindex', token: T }).all.noindex).toBe(true);
  });
});

describe('parseRobotsDirectives', () => {
  it.each([
    ['noindex, follow', ''],
    ['', 'googlebot: noindex, nofollow'],
    ['', 'unavailable_after: Wed, 25 Jun 2026 15:00:00 PST, none'],
  ])('is the all projection of parseDirectives (%s | %s)', (m, x) => {
    const { all } = parseDirectives({ metaRobots: m, xRobotsTag: x, token: T });
    expect(parseRobotsDirectives(m, x, T)).toEqual({ noindex: all.noindex, nofollow: all.nofollow });
  });
});
