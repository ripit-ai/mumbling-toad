/**
 * Default location of the crawl sessions database, per platform.
 */
import os from 'node:os';
import { posix, win32 } from 'node:path';

export interface DefaultDbPathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

const DB_FILE = 'crawls.db';
const APP_DIR = 'mumbling-toad';

export function defaultDbPath(opts: DefaultDbPathOptions = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? os.homedir();

  if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA'] || win32.join(home, 'AppData', 'Local');
    return win32.join(localAppData, APP_DIR, DB_FILE);
  }
  if (platform === 'darwin') {
    return posix.join(home, 'Library', 'Application Support', APP_DIR, DB_FILE);
  }
  const dataHome = env['XDG_DATA_HOME'] || posix.join(home, '.local', 'share');
  return posix.join(dataHome, APP_DIR, DB_FILE);
}
