import { describe, it, expect } from 'vitest';
import { deriveIndexability } from './indexability.js';
import type { FetchStatus } from './types.js';

const base = { canonical: '', metaRobots: '', xRobotsTag: '' };
const run = (
  fields: Partial<typeof base> = {},
  statusCode: number | null = 200,
  fetchStatus: FetchStatus = 'ok',
  finalUrl = 'https://example.com/this'
) => deriveIndexability({ fields: { ...base, ...fields }, statusCode, fetchStatus, finalUrl, robotsToken: 'MumblingToad' });

describe('deriveIndexability', () => {
  it('is indexable with no reasons for a clean page', () => {
    expect(run()).toEqual({ isIndexable: true, reasons: [] });
  });

  it('is not indexable when rendering failed', () => {
    const r = run({}, 200, 'render-error');
    expect(r.isIndexable).toBe(false);
    expect(r.reasons).toContain('render failed');
  });

  it('reports noindex + canonical mismatch in order', () => {
    const r = run({ metaRobots: 'noindex', canonical: 'https://example.com/other' });
    expect(r.isIndexable).toBe(false);
    expect(r.reasons).toEqual(['noindex meta tag', 'canonical mismatch']);
  });

  it('reports 404 + noindex together', () => {
    const r = run({ metaRobots: 'noindex', xRobotsTag: 'noindex' }, 404, 'http-error');
    expect(r.reasons).toEqual(['noindex meta tag', 'X-Robots-Tag noindex', 'HTTP 404']);
  });

  it('reports no response for network-error', () => {
    expect(run({}, null, 'network-error')).toEqual({ isIndexable: false, reasons: ['no response'] });
  });

  it('reports redirect, robots block and non-HTML', () => {
    expect(run({}, 301, 'redirect').reasons).toEqual(['redirect']);
    expect(run({}, null, 'blocked-robots').reasons).toEqual(['blocked by robots.txt']);
    expect(run({}, 200, 'non-html').reasons).toEqual(['non-HTML content']);
  });

  it("ignores an X-Robots-Tag noindex scoped to another bot", () => {
    expect(run({ xRobotsTag: 'googlebot: noindex, nofollow' })).toEqual({ isIndexable: true, reasons: [] });
  });

  it('honours an X-Robots-Tag noindex scoped to our token', () => {
    expect(run({ xRobotsTag: 'mumblingtoad: noindex' }).reasons).toEqual(['X-Robots-Tag noindex']);
    expect(run({ xRobotsTag: 'MumblingToad: NoIndex' }).reasons).toEqual(['X-Robots-Tag noindex']);
  });

  it('treats none as noindex', () => {
    expect(run({ metaRobots: 'none' }).reasons).toEqual(['noindex meta tag']);
  });

  it('does not read noindex inside another word', () => {
    expect(run({ metaRobots: 'noindexed' }).isIndexable).toBe(true);
  });
});
