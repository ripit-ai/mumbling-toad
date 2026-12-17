import { describe, it, expect } from 'vitest';
import { defaultDbPath } from './paths.js';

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
