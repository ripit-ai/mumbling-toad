import { describe, expect, it } from 'vitest';
import { viewerCommand } from './viewer.js';

describe('viewerCommand', () => {
  it('uses open on macOS', () => {
    expect(viewerCommand('darwin', {}, '/a/b.png')).toEqual({ cmd: 'open', args: ['/a/b.png'] });
  });

  it('uses cmd /c start on Windows', () => {
    expect(viewerCommand('win32', {}, 'C:\\a\\b.png')).toEqual({
      cmd: 'cmd',
      args: ['/c', 'start', '', 'C:\\a\\b.png'],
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
