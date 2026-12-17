/**
 * Default location of the crawl sessions database, per platform.
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, extname, join, posix, resolve, win32 } from 'node:path';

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

/** Folder holding every session's screenshots: `<db folder>/<db name without extension>.screenshots`. */
export function screenshotsRoot(dbPath: string): string {
  return join(dirname(dbPath), `${basename(dbPath, extname(dbPath))}.screenshots`);
}

/** A page's screenshot file: `<root>/<session id>/<sha1 of the canonical URL>.png`, absolute and relative to the db folder. */
export function screenshotFile(
  dbPath: string,
  sessionId: number,
  canonicalUrl: string,
): { absolute: string; relative: string } {
  const name = `${createHash('sha1').update(canonicalUrl).digest('hex')}.png`;
  const root = screenshotsRoot(dbPath);
  return {
    absolute: join(root, String(sessionId), name),
    relative: `${basename(root)}/${sessionId}/${name}`,
  };
}

/** Absolute path of a stored (db-folder-relative) screenshot path. */
export function resolveScreenshot(dbPath: string, relative: string): string {
  return resolve(dirname(dbPath), relative);
}

/** Remove a session's screenshot folder; a missing folder is fine. */
export function removeSessionScreenshots(dbPath: string, sessionId: number): void {
  rmSync(join(screenshotsRoot(dbPath), String(sessionId)), { recursive: true, force: true });
}
