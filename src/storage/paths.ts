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
export const APP_DIR = 'mumbling-toad';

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

/** Where people put spelling dictionaries: one place for every database. */
export function defaultDictionaryFolder(opts: DefaultDbPathOptions = {}): string {
  const path = (opts.platform ?? process.platform) === 'win32' ? win32 : posix;
  return path.join(path.dirname(defaultDbPath(opts)), 'dictionaries');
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

/**
 * The absolute path exports print for a page's screenshot, or null when it has none. The path is
 * computed from the session and URL (as the crawl named the file), never from the stored text, so a
 * tampered database can't make an export point at an arbitrary file.
 */
export function absoluteScreenshot(
  dbPath: string,
  sessionId: number,
  page: { url: string; screenshotPath: string | null },
): string | null {
  return page.screenshotPath ? resolve(screenshotFile(dbPath, sessionId, page.url).absolute) : null;
}

/**
 * Remove a session's screenshot folder; a missing folder is fine. Never throws: the session's rows are
 * already gone when this runs, so a folder that can't be removed (e.g. EACCES) is returned as a warning
 * for the caller to show, or null when it was removed.
 */
export function removeSessionScreenshots(dbPath: string, sessionId: number): string | null {
  try {
    rmSync(join(screenshotsRoot(dbPath), String(sessionId)), { recursive: true, force: true });
    return null;
  } catch (err) {
    return `Could not remove the screenshots of session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
