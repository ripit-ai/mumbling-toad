import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../storage/store.js';
import { tmpDir } from '../storage/test-helpers.js';
import { makeSession, seedPages } from '../test-support/pages.js';
import { CSV_COLUMNS, exportResults } from './index.js';

describe('exportResults', () => {
  let store: Store;
  let sid: number;
  let dir: string;

  beforeEach(() => {
    store = Store.open(':memory:');
    sid = makeSession(store, 'https://example.com/');
    dir = tmpDir();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    store.close();
  });

  it('names files after the sanitized domain and a YYYYMMDD-HHmmss timestamp', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-15T10:30:00.000Z'));
    expect(exportResults(store, sid, 'https://my_site.com:8080', dir)).toEqual({
      csvPath: `${dir}/my-site-com-8080-20250115-103000.csv`,
      jsonPath: `${dir}/my-site-com-8080-20250115-103000.json`,
    });
    expect(exportResults(store, sid, 'http://SUB.Example.COM', dir).csvPath).toBe(
      `${dir}/sub-example-com-20250115-103000.csv`,
    );
  });

  it('defaults to the current working directory', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-15T10:30:00.000Z'));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    expect(exportResults(store, sid, 'https://example.com').csvPath).toBe(
      `${dir}/example-com-20250115-103000.csv`,
    );
  });

  it('writes a CSV whose header equals CSV_COLUMNS', () => {
    seedPages(store, sid, 3, 'https://example.com');
    const { csvPath } = exportResults(store, sid, 'example.com', dir);
    const lines = readFileSync(csvPath, 'utf8').trim().split('\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(4);
  });

  it('writes JSON with the session metadata, stats and pages', () => {
    seedPages(store, sid, 3, 'https://example.com');
    const { jsonPath } = exportResults(store, sid, 'example.com', dir);
    const out = JSON.parse(readFileSync(jsonPath, 'utf8'));
    expect(out.session.id).toBe(sid);
    expect(out.session.startUrl).toBe('https://example.com/');
    expect(out.session.options).toBeDefined();
    expect(out.stats.pagesCrawled).toBe(3);
    expect(out.pages).toHaveLength(3);
  });

  it('includes rows still waiting in the write buffer', () => {
    seedPages(store, sid, 1, 'https://example.com');
    store.buffer.enqueue(() => {
      store.db
        .prepare('UPDATE pages SET title = ? WHERE session_id = ?')
        .run('buffered', sid);
    });
    const { jsonPath } = exportResults(store, sid, 'example.com', dir);
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).pages[0].title).toBe('buffered');
  });

  it('streams a 12,000-row session through pages.iterate, never reading > 5,000 rows at once', () => {
    seedPages(store, sid, 12_000, 'https://example.com');
    const iterate = vi.spyOn(store.pages, 'iterate');
    const window = vi.spyOn(store.pages, 'window');
    const all = vi.spyOn(store.db, 'prepare');
    const { csvPath, jsonPath } = exportResults(store, sid, 'example.com', dir);

    expect(iterate).toHaveBeenCalled();
    for (const call of iterate.mock.calls) expect(call[1] ?? 5000).toBeLessThanOrEqual(5000);
    for (const call of window.mock.calls) expect(call[2]).toBeLessThanOrEqual(5000);
    // No unbounded SELECT over all pages of the session.
    for (const [sql] of all.mock.calls) {
      if (/FROM pages p/.test(sql) && !/LIMIT/.test(sql) && !/u\.url = \?/.test(sql)) {
        throw new Error(`unbounded page read: ${sql}`);
      }
    }
    expect(readFileSync(csvPath, 'utf8').trim().split('\n')).toHaveLength(12_001);
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).pages).toHaveLength(12_000);
  });
});
