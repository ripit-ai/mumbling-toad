import { describe, expect, it } from 'vitest';
import { parseRobotsDirectives } from './robots-directives.js';

const T = 'MumblingToad';
const none = { noindex: false, nofollow: false };

describe('parseRobotsDirectives', () => {
  it('reads nothing from empty values', () => {
    expect(parseRobotsDirectives('', '', T)).toEqual(none);
  });

  it('reads meta nofollow and noindex', () => {
    expect(parseRobotsDirectives('nofollow', '', T)).toEqual({ noindex: false, nofollow: true });
    expect(parseRobotsDirectives('noindex, follow', '', T)).toEqual({ noindex: true, nofollow: false });
    expect(parseRobotsDirectives('index,nofollow', '', T)).toEqual({ noindex: false, nofollow: true });
  });

  it('treats none as noindex and nofollow', () => {
    expect(parseRobotsDirectives('none', '', T)).toEqual({ noindex: true, nofollow: true });
    expect(parseRobotsDirectives('', 'none', T)).toEqual({ noindex: true, nofollow: true });
  });

  it('is case-insensitive', () => {
    expect(parseRobotsDirectives('NoFollow', '', T)).toEqual({ noindex: false, nofollow: true });
    expect(parseRobotsDirectives('', 'NOINDEX', T)).toEqual({ noindex: true, nofollow: false });
    expect(parseRobotsDirectives('', 'MUMBLINGTOAD: NoFollow', T)).toEqual({ noindex: false, nofollow: true });
  });

  it('does not match a directive inside another word', () => {
    expect(parseRobotsDirectives('nofollowish, noindexed', '', T)).toEqual(none);
  });

  it('reads a plain X-Robots-Tag', () => {
    expect(parseRobotsDirectives('', 'nofollow', T)).toEqual({ noindex: false, nofollow: true });
    expect(parseRobotsDirectives('', 'noarchive, noindex', T)).toEqual({ noindex: true, nofollow: false });
  });

  it('applies an X-Robots-Tag prefixed with our token', () => {
    expect(parseRobotsDirectives('', 'mumblingtoad: noindex, nofollow', T)).toEqual({ noindex: true, nofollow: true });
  });

  it("ignores an X-Robots-Tag prefixed with another bot's token, for every directive after it", () => {
    expect(parseRobotsDirectives('', 'googlebot: noindex, nofollow', T)).toEqual(none);
    expect(parseRobotsDirectives('', 'googlebot: noindex', 'Googlebot')).toEqual({ noindex: true, nofollow: false });
  });

  it('handles mixed comma lists from repeated headers', () => {
    // "X-Robots-Tag: noarchive" + "X-Robots-Tag: googlebot: noindex" + "X-Robots-Tag: mumblingtoad: nofollow"
    expect(parseRobotsDirectives('', 'noarchive, googlebot: noindex, mumblingtoad: nofollow', T)).toEqual({
      noindex: false,
      nofollow: true,
    });
    expect(parseRobotsDirectives('', 'nofollow, googlebot: noindex', T)).toEqual({ noindex: false, nofollow: true });
  });

  it('does not take a value directive for a bot prefix', () => {
    expect(parseRobotsDirectives('', 'max-snippet: 20, nofollow', T)).toEqual({ noindex: false, nofollow: true });
    expect(parseRobotsDirectives('', 'unavailable_after: 25 Jun 2010 15:00:00 PST, noindex', T)).toEqual({
      noindex: true,
      nofollow: false,
    });
    expect(parseRobotsDirectives('', 'googlebot: max-snippet: 20, noindex', T)).toEqual(none);
  });

  it('reads space- and semicolon-separated directives', () => {
    expect(parseRobotsDirectives('noindex nofollow', '', T)).toEqual({ noindex: true, nofollow: true });
    expect(parseRobotsDirectives('noindex;nofollow', '', T)).toEqual({ noindex: true, nofollow: true });
    expect(parseRobotsDirectives('', 'noindex nofollow', T)).toEqual({ noindex: true, nofollow: true });
    expect(parseRobotsDirectives('', 'mumblingtoad: noindex; nofollow', T)).toEqual({ noindex: true, nofollow: true });
  });

  it('does not take a comma inside an unavailable_after date for a bot prefix', () => {
    expect(parseRobotsDirectives('', 'unavailable_after: Wed, 25 Jun 2026 15:00:00 PST, nofollow', T)).toEqual({
      noindex: false,
      nofollow: true,
    });
    expect(
      parseRobotsDirectives('', 'unavailable_after: Wednesday, 25-Jun-26 15:00:00 PST, noindex', T),
    ).toEqual({ noindex: true, nofollow: false });
  });

  it('does not take a URL scheme for a bot prefix', () => {
    expect(parseRobotsDirectives('', 'https://example.com/, nofollow', T)).toEqual({ noindex: false, nofollow: true });
  });

  it('combines meta and header directives', () => {
    expect(parseRobotsDirectives('noindex', 'nofollow', T)).toEqual({ noindex: true, nofollow: true });
  });
});
