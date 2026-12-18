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

describe('parseDirectives adversarial inputs', () => {
  const meta = (metaRobots: string) => parseDirectives({ metaRobots, xRobotsTag: '', token: T });
  const header = (xRobotsTag: string) => parseDirectives({ metaRobots: '', xRobotsTag, token: T });

  it('keeps a boolean after a space-separated value directive', () => {
    expect(meta('max-image-preview:large noindex').all).toEqual(set({ maxImagePreview: 'large', noindex: true }));
    expect(meta('max-snippet:20 noindex').all).toEqual(set({ maxSnippet: 20, noindex: true }));
    expect(meta('max-snippet: 20 noindex').all).toEqual(set({ maxSnippet: 20, noindex: true }));
    expect(meta('unavailable_after: 2026-06-25 noindex').all).toEqual(
      set({ unavailableAfter: '2026-06-25', noindex: true }),
    );
  });

  it('reads index, follow and booleans after a comma date', () => {
    expect(header('unavailable_after: 2026-06-25, follow noindex').all).toEqual(
      set({ unavailableAfter: '2026-06-25', noindex: true }),
    );
    expect(header('unavailable_after: 2026-06-25, index nofollow').all).toEqual(
      set({ unavailableAfter: '2026-06-25', nofollow: true }),
    );
    expect(meta('unavailable_after: Wed, 25 Jun 2026, follow noindex').all).toEqual(
      set({ unavailableAfter: 'wed, 25 jun 2026', noindex: true }),
    );
  });

  it('does not join later parts to a date once a directive ended it', () => {
    expect(header('unavailable_after: 2026-06-25, noindex, bogus words').all).toEqual(
      set({ unavailableAfter: '2026-06-25', noindex: true }),
    );
  });

  it('files value directives after a bot prefix into that bot', () => {
    const out = header('googlebot: max-snippet: 5, bingbot: unavailable_after: 2026-06-25');
    expect(out.googlebot).toEqual(set({ maxSnippet: 5 }));
    expect(out.bingbot).toEqual(set({ unavailableAfter: '2026-06-25' }));
    expect(out.all).toEqual(set({}));
    expect(header('mumblingtoad: max-snippet: 7').all).toEqual(set({ maxSnippet: 7 }));
  });

  it('does not read https:// or a time fragment as a bot prefix', () => {
    expect(header('googlebot: noindex, https://example.com/x, nofollow').googlebot).toEqual(set({ noindex: true, nofollow: true }));
    expect(header('unavailable_after: 25 Jun 2026, 15:00:00 PST, noindex').all).toEqual(
      set({ unavailableAfter: '25 jun 2026, 15:00:00 pst', noindex: true }),
    );
  });

  it('ignores invalid value directives and caps input length', () => {
    expect(meta('max-snippet: abc, max-image-preview: huge').all).toEqual(set({}));
    expect(header(`${'a'.repeat(5000)}, noindex`).all).toEqual(set({}));
    expect(header(`a: ${'\n'.repeat(5000)}x`).all).toEqual(set({}));
  });
});
