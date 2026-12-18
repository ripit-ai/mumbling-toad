import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { screenshotFile } from './storage/paths.js';
import { openInViewer, openScreenshot, screenshotToOpen, viewerCommand, type SpawnLike } from './viewer.js';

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

/** A spawn stand-in whose child emits `event` (with `arg`) on the next tick. */
function fakeSpawn(event: 'error' | 'exit', arg: unknown) {
  const calls: { cmd: string; args: readonly string[] }[] = [];
  const spawn: SpawnLike = (cmd, args) => {
    calls.push({ cmd, args });
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    setImmediate(() => child.emit(event, arg));
    return child;
  };
  return { spawn, calls };
}

describe('openInViewer', () => {
  const file = '/data/crawls.screenshots/1/a.png';
  const noViewer = { ok: false, message: `No image viewer found; the screenshot is at ${file}` };
  const enoent = Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' });

  it('spawns the platform viewer and resolves ok on exit 0', async () => {
    const { spawn, calls } = fakeSpawn('exit', 0);
    await expect(openInViewer(file, { spawn, platform: 'linux', env: {} })).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ cmd: 'xdg-open', args: [file] }]);
  });

  it('reports no viewer when the command is missing (ENOENT)', async () => {
    const { spawn } = fakeSpawn('error', enoent);
    await expect(openInViewer(file, { spawn, platform: 'linux', env: {} })).resolves.toEqual(noViewer);
  });

  it('reports no viewer when spawn itself throws', async () => {
    const spawn: SpawnLike = () => {
      throw enoent;
    };
    await expect(openInViewer(file, { spawn, platform: 'darwin', env: {} })).resolves.toEqual(noViewer);
  });

  it('reports a non-zero exit as a failure outside Windows', async () => {
    const { spawn } = fakeSpawn('exit', 4);
    await expect(openInViewer(file, { spawn, platform: 'linux', env: {} })).resolves.toEqual(noViewer);
  });

  it('treats a non-zero exit as success on Windows (explorer.exe exits 1 on success)', async () => {
    const { spawn, calls } = fakeSpawn('exit', 1);
    await expect(openInViewer(file, { spawn, platform: 'win32', env: {} })).resolves.toEqual({ ok: true });
    expect(calls[0]!.cmd).toBe('explorer.exe');
  });

  it('still reports a spawn error on Windows', async () => {
    const { spawn } = fakeSpawn('error', enoent);
    await expect(openInViewer(file, { spawn, platform: 'win32', env: {} })).resolves.toEqual(noViewer);
  });
});

describe('openScreenshot', () => {
  it('reports success briefly', async () => {
    const flash = vi.fn();
    await openScreenshot('/a.png', async () => ({ ok: true }), () => true, flash);
    expect(flash).toHaveBeenCalledWith('Opened screenshot');
  });

  it("reports the viewer's failure message", async () => {
    const flash = vi.fn();
    await openScreenshot('/a.png', async () => ({ ok: false, message: 'No image viewer found' }), () => true, flash);
    expect(flash).toHaveBeenCalledWith('No image viewer found');
  });

  it('says nothing once the page detail closed or moved to another page', async () => {
    const flash = vi.fn();
    await openScreenshot('/a.png', async () => ({ ok: true }), () => false, flash);
    expect(flash).not.toHaveBeenCalled();
  });
});
