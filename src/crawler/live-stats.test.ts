import { afterEach, describe, expect, it } from 'vitest';
import { rebuildStats } from '../storage/stats.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { countPage, emptyStats, statsAt } from './live-stats.js';

describe('countPage', () => {
  let store: Store | undefined;
  afterEach(() => store?.close());

  it('counts what rebuildStats reads back from the same rows', () => {
    const pages = [
      makeNewPage('https://e.com/', { crawlDepth: 0, responseTimeMs: 5, contentType: 'Text/HTML; charset=utf-8' }),
      makeNewPage('https://e.com/gone', { statusCode: 404, fetchStatus: 'http-error', isIndexable: false, responseTimeMs: 7 }),
      makeNewPage('https://e.com/js', { statusCode: 200, fetchStatus: 'render-error', isIndexable: false }),
      makeNewPage('https://e.com/deep', { crawlDepth: 25, statusCode: 301, fetchStatus: 'redirect', isIndexable: false, contentType: '' }),
      makeNewPage('https://e.com/dead', { statusCode: null, fetchStatus: 'network-error', isIndexable: false, responseTimeMs: 999, contentType: '' }),
    ];
    store = Store.open(tmpFile());
    const sid = makeSession(store);
    const live = emptyStats();
    for (const page of pages) {
      store.pages.upsert(sid, page);
      countPage(live, page);
    }
    const counts = ({ pagesCrawled, errors, indexableCount, nonIndexableCount, statusCodes, contentTypes, depths, totalResponseTimeMs }: typeof live) =>
      ({ pagesCrawled, errors, indexableCount, nonIndexableCount, statusCodes, contentTypes, depths, totalResponseTimeMs });
    expect(counts(live)).toEqual(counts(rebuildStats(store, sid, 0)));
    expect(counts(live)).toEqual({
      pagesCrawled: 5, errors: 3, indexableCount: 1, nonIndexableCount: 4, totalResponseTimeMs: 32,
      statusCodes: { '2xx': 2, '3xx': 1, '4xx': 1 }, contentTypes: { 'text/html': 3 }, depths: { '0': 1, '1': 3, '11+': 1 },
    });
  });
});

describe('statsAt', () => {
  const stats = { ...emptyStats(), startTime: 1_000, pausedDurationMs: 50 };

  it('leaves the clock running when not paused', () => {
    expect(statsAt(stats, 0, 5_000)).toEqual(stats);
  });

  it('counts a pause in progress and stops the clock at the snapshot', () => {
    expect(statsAt(stats, 3_000, 5_000)).toMatchObject({ pausedDurationMs: 2_050, endTime: 5_000 });
  });

  it('keeps the end of a run that has ended', () => {
    expect(statsAt({ ...stats, endTime: 4_000 }, 3_000, 5_000).endTime).toBe(4_000);
  });
});
