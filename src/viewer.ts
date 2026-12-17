import { spawn } from 'node:child_process';

/** The command that opens `file` in the system's default image viewer. */
export function viewerCommand(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  file: string,
): { cmd: string; args: string[] } {
  if (platform === 'darwin') return { cmd: 'open', args: [file] };
  if (platform === 'win32') return { cmd: 'cmd', args: ['/c', 'start', '', file] };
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
      child.on('exit', (code) => settle(code === 0 ? { ok: true } : failed));
      child.unref();
    } catch {
      settle(failed);
    }
  });
}
