import { describe, expect, it } from 'vitest';
import { getHintsText, pauseToggleRefusal, sessionLabel, shortenPath } from './status-bar.js';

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

describe('getHintsText', () => {
  it('offers pause while crawling and analyze otherwise, within 100 columns with the console badge', () => {
    expect(getHintsText(false)).toContain('p Pause');
    expect(getHintsText(false)).not.toContain('a Analyze');
    const idle = getHintsText(false, false);
    expect(idle).toContain('a Analyze');
    expect(idle).not.toContain('p Pause');
    expect('[C: 99] '.length + idle.length + 2).toBeLessThanOrEqual(100);
  });

  it('labels q as going back to the URL prompt, not quitting', () => {
    for (const hints of [getHintsText(false), getHintsText(true), getHintsText(false, false)]) {
      expect(hints).toContain('q Back');
      expect(hints).not.toContain('q Quit');
      expect('[C: 99] '.length + hints.length + 2).toBeLessThanOrEqual(100);
    }
  });

  it('hints the new keys within 100 columns', () => {
    for (const hints of [getHintsText(false), getHintsText(true), getHintsText(false, false)]) {
      for (const hint of ['/ Search', 'F Filter', 'S Sort', '1/2/3 View', 'e Export', 'E Exports']) expect(hints).toContain(hint);
      expect('[C: 99] '.length + hints.length + 2).toBeLessThanOrEqual(100);
    }
  });
});

describe('pauseToggleRefusal (C6)', () => {
  it('refuses to resume a paused crawl while an `a` analysis runs, so it never overlaps the engine analysis', () => {
    expect(pauseToggleRefusal(true, true)).toMatch(/analysis/i);
  });
  it('allows pausing, and resuming once no analysis runs', () => {
    expect(pauseToggleRefusal(false, true)).toBeNull();
    expect(pauseToggleRefusal(true, false)).toBeNull();
    expect(pauseToggleRefusal(false, false)).toBeNull();
  });
});
