import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize, resolve } from 'node:path';
import { tmpDir } from './test-helpers.js';
import { absoluteScreenshot, defaultDbPath, removeSessionScreenshots, screenshotFile, screenshotsRoot } from './paths.js';

describe('screenshot paths', () => {
  it('screenshotsRoot sits next to the database', () =>
    expect(screenshotsRoot('/d/crawls.db')).toBe(normalize('/d/crawls.screenshots')));

  it('screenshotFile hashes the canonical URL', () => {
    const sha = createHash('sha1').update('https://e.com/').digest('hex');
    expect(screenshotFile('/d/crawls.db', 3, 'https://e.com/')).toEqual({
      absolute: normalize(`/d/crawls.screenshots/3/${sha}.png`),
      relative: `crawls.screenshots/3/${sha}.png`,
    });
  });

  it('removeSessionScreenshots removes one session folder and tolerates a missing one', () => {
    const dir = tmpDir();
    const db = join(dir, 'x.db');
    for (const id of [1, 2]) {
      mkdirSync(join(dir, 'x.screenshots', String(id)), { recursive: true });
      writeFileSync(join(dir, 'x.screenshots', String(id), 'a.png'), 'p');
    }
    removeSessionScreenshots(db, 1);
    expect(existsSync(join(dir, 'x.screenshots', '1'))).toBe(false);
    expect(existsSync(join(dir, 'x.screenshots', '2', 'a.png'))).toBe(true);
    expect(() => removeSessionScreenshots(db, 9)).not.toThrow();
  });
});

describe('defaultDbPath', () => {
  it('linux uses XDG_DATA_HOME', () =>
    expect(defaultDbPath({ env: { XDG_DATA_HOME: '/x' }, platform: 'linux', home: '/h' })).toBe('/x/mumbling-toad/crawls.db'));
  it('linux falls back to ~/.local/share', () =>
    expect(defaultDbPath({ env: {}, platform: 'linux', home: '/h' })).toBe('/h/.local/share/mumbling-toad/crawls.db'));
  it('darwin', () =>
    expect(defaultDbPath({ env: {}, platform: 'darwin', home: '/h' })).toBe('/h/Library/Application Support/mumbling-toad/crawls.db'));
  it('win32', () =>
    expect(defaultDbPath({ env: { LOCALAPPDATA: 'C:\\L' }, platform: 'win32', home: 'C:\\h' })).toBe('C:\\L\\mumbling-toad\\crawls.db'));
});

describe('absoluteScreenshot with a relative database path', () => {
  it('returns an absolute path resolved against the current directory', () => {
    const p = absoluteScreenshot('crawls.db', 2, { url: 'https://e.com/', screenshotPath: 'x' });
    expect(p).not.toBeNull();
    expect(isAbsolute(p!)).toBe(true);
    expect(p).toBe(resolve(screenshotFile('crawls.db', 2, 'https://e.com/').absolute));
  });
});
