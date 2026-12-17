import { describe, expect, it } from 'vitest';
import { screenshotFile } from './storage/paths.js';
import { screenshotToOpen, viewerCommand } from './viewer.js';

describe('viewerCommand', () => {
  it('uses open on macOS', () => {
    expect(viewerCommand('darwin', {}, '/a/b.png')).toEqual({ cmd: 'open', args: ['/a/b.png'] });
  });

  it('uses explorer.exe without a shell on Windows', () => {
    expect(viewerCommand('win32', {}, 'C:\\a\\b&c.png')).toEqual({
      cmd: 'explorer.exe',
      args: ['C:\\a\\b&c.png'],
    });
  });

  it('uses wslview on Linux under WSL', () => {
    expect(viewerCommand('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, '/a/b.png')).toEqual({
      cmd: 'wslview',
      args: ['/a/b.png'],
    });
  });

  it('uses xdg-open on other Linux', () => {
    expect(viewerCommand('linux', {}, '/a/b.png')).toEqual({ cmd: 'xdg-open', args: ['/a/b.png'] });
  });
});

describe('screenshotToOpen', () => {
  const db = '/data/crawls.db';
  const url = 'https://example.com/a';
  const regular = () => ({ isFile: () => true, isSymbolicLink: () => false });

  it('returns the recomputed path for a regular file', () => {
    const page = { url, screenshotPath: 'x.png' };
    expect(screenshotToOpen(db, 3, page, regular)).toBe(screenshotFile(db, 3, url).absolute);
  });

  it('returns null without a stored screenshot', () => {
    expect(screenshotToOpen(db, 3, { url, screenshotPath: null }, regular)).toBeNull();
  });

  it('never uses the stored path', () => {
    const seen: string[] = [];
    const result = screenshotToOpen(db, 3, { url, screenshotPath: '../../etc/passwd' }, (f) => {
      seen.push(f);
      return regular();
    });
    expect(result).toBe(screenshotFile(db, 3, url).absolute);
    expect(seen).toEqual([result]);
  });

  it('returns null for a missing file or a symlink', () => {
    const page = { url, screenshotPath: 'x.png' };
    expect(screenshotToOpen(db, 3, page, () => null)).toBeNull();
    expect(screenshotToOpen(db, 3, page, () => ({ isFile: () => false, isSymbolicLink: () => true }))).toBeNull();
  });
});
