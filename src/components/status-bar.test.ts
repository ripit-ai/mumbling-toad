import { describe, expect, it } from 'vitest';
import { sessionLabel, shortenPath } from './status-bar.js';

describe('shortenPath', () => {
  it('replaces the home directory with ~', () => {
    expect(shortenPath('/home/u/.local/share/mumbling-toad/crawls.db', 40, '/home/u')).toBe(
      '~/.local/share/mumbling-toad/crawls.db',
    );
  });

  it('drops leading directories beyond the limit', () => {
    expect(shortenPath('/home/u/.local/share/mumbling-toad/crawls.db', 26, '/home/u')).toBe('…/mumbling-toad/crawls.db');
    expect(shortenPath('/a/b/c/very-long-database-name.db', 10, '/home/u')).toBe('…/very-long-database-name.db');
  });
});

describe('sessionLabel', () => {
  const path = '/home/u/.local/share/mumbling-toad/crawls.db';

  it('shows the shortened path and session id when there is room', () => {
    expect(sessionLabel(path, 3)).toMatch(/crawls\.db #3$/);
  });

  it('falls back to the file name, then the id, then nothing', () => {
    expect(sessionLabel(path, 3, 14)).toBe('crawls.db #3');
    expect(sessionLabel(path, 3, 5)).toBe('#3');
    expect(sessionLabel(path, 3, 1)).toBe('');
    expect(sessionLabel(undefined, 3)).toBe('');
  });
});
