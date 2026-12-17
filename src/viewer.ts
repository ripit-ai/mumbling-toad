import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { screenshotFile } from './storage/paths.js';

/** The command that opens `file` in the system's default image viewer. */
export function viewerCommand(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  file: string,
): { cmd: string; args: string[] } {
  if (platform === 'darwin') return { cmd: 'open', args: [file] };
  // No shell: cmd.exe would re-parse the path, so `&` or `|` in it could run commands.
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [file] };
  if (env['WSL_DISTRO_NAME']) return { cmd: 'wslview', args: [file] };
  return { cmd: 'xdg-open', args: [file] };
}

/** Open `file` in the system viewer, detached. A missing viewer or a failing one resolves `ok: false`. */
export function openInViewer(file: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { cmd, args } = viewerCommand(process.platform, process.env, file);
  const failed = { ok: false as const, message: `No image viewer found; the screenshot is at ${file}` };
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: { ok: true } | { ok: false; message: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => settle(failed));
      // explorer.exe often exits 1 even on success, so on Windows only a spawn error is a failure.
      child.on('exit', (code) => settle(code === 0 || process.platform === 'win32' ? { ok: true } : failed));
      child.unref();
    } catch {
      settle(failed);
    }
  });
}

type StatLike = { isFile(): boolean; isSymbolicLink(): boolean } | null;

function lstatOrNull(file: string): StatLike {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * The screenshot file to open for a page, or null. The stored path is only a flag that a screenshot exists:
 * the file is recomputed from the session and the page's URL, so a doctored database can't point elsewhere.
 * It must be a regular file, not a symlink.
 */
export function screenshotToOpen(
  dbPath: string,
  sessionId: number,
  page: { url: string; screenshotPath: string | null },
  stat: (file: string) => StatLike = lstatOrNull,
): string | null {
  if (!page.screenshotPath) return null;
  const file = screenshotFile(dbPath, sessionId, page.url).absolute;
  const info = stat(file);
  return info && info.isFile() && !info.isSymbolicLink() ? file : null;
}
