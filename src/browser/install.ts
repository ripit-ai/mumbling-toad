/**
 * The browser that renders JavaScript (Chromium's headless shell): whether it is there, and getting it.
 * It is downloaded by Playwright's own installer, into Playwright's own folder.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright';
import { CHROMIUM_MISSING_MESSAGE, launchBrowser } from '../crawler/renderer.js';

export type BrowserState = { kind: 'ready' } | { kind: 'missing' } | { kind: 'broken'; message: string };

/**
 * The folder Playwright keeps the headless shell in, whether or not it is there; null if it can't be told.
 * Playwright only names the full browser's path: the shell is beside it, under the same build number.
 */
export function browserFolder(): string | null {
    let full = chromium.executablePath();
    while (!/^chromium-\d+$/.test(basename(full))) {
        if (dirname(full) === full) return null;
        full = dirname(full);
    }
    return join(dirname(full), basename(full).replace('chromium-', 'chromium_headless_shell-'));
}

/**
 * Start the browser and close it again: the only check that also finds missing system libraries.
 * One that can't start because its download was cut short while unpacking is missing: Playwright marks a
 * folder when it is complete, and its installer downloads an unmarked one again.
 */
export async function probeBrowser(executablePath?: string, folder = executablePath ? null : browserFolder()): Promise<BrowserState> {
    try {
        await (await launchBrowser(executablePath)).close();
        return { kind: 'ready' };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const incomplete = folder !== null && !existsSync(join(folder, 'INSTALLATION_COMPLETE'));
        return message === CHROMIUM_MISSING_MESSAGE || incomplete ? { kind: 'missing' } : { kind: 'broken', message };
    }
}

export interface InstallProgress {
    percent: number;
    /** The download's size, as the installer writes it: `114.3 MiB`. */
    total: string;
}

/** The progress in one line of the installer's output (checked against Playwright 1.63.0). */
export function parseProgress(line: string): InstallProgress | null {
    const match = /(\d+)% of ([\d.]+ \w+)/.exec(stripVTControlCharacters(line));
    return match ? { percent: Number(match[1]), total: match[2]! } : null;
}

/** `--no-remove`: otherwise the installer deletes browsers that it thinks no other project uses. */
function installCommand(): string[] {
    const cli = join(dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
    return [process.execPath, cli, 'install', '--only-shell', '--no-remove', 'chromium'];
}

/** End the installer and the download process it starts. */
function endTree(child: ChildProcess): void {
    if (child.pid === undefined) return;
    if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
        return;
    }
    try {
        process.kill(-child.pid, 'SIGTERM');
    } catch {
        // It has just ended.
    }
}

const aborted = (): Error => new DOMException('The download was cancelled', 'AbortError');

/** Download the browser. Rejects with the installer's reason, or with an AbortError once a cancelled one has ended. */
export async function installBrowser(opts: {
    signal?: AbortSignal;
    onProgress?: (progress: InstallProgress) => void;
    /** For tests: what to run instead of Playwright's installer. */
    command?: readonly string[];
} = {}): Promise<void> {
    const { signal, onProgress } = opts;
    if (signal?.aborted) throw aborted();
    const [file, ...args] = opts.command ?? installCommand();
    // A process group of its own, so that cancelling also ends the download process.
    const child = spawn(file!, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    const cancel = () => endTree(child);
    signal?.addEventListener('abort', cancel, { once: true });
    // The app exiting mid-download must not leave it running.
    process.once('exit', cancel);

    let reason: string | null = null;
    let total: string | null = null;
    const onLine = (line: string) => {
        const progress = parseProgress(line);
        if (progress) {
            // A small helper is downloaded after the browser: the bar doesn't start again for it.
            total ??= progress.total;
            if (progress.total === total && !signal?.aborted) onProgress?.(progress);
            return;
        }
        // The first error is the cause; the installer then wraps it in more general ones.
        reason ??= /^\s*\[?(?:\w*Error): (.+?)(?:\] \{)?$/.exec(stripVTControlCharacters(line))?.[1]?.trim() ?? null;
    };
    const ends = [child.stdout, child.stderr].map((stream) => {
        let rest = '';
        stream.setEncoding('utf8').on('data', (chunk: string) => {
            const lines = (rest + chunk).split(/[\r\n]+/);
            rest = lines.pop()!;
            lines.forEach(onLine);
        });
        return () => onLine(rest);
    });
    try {
        const code = await new Promise<number | null>((resolve, reject) => {
            child.on('error', reject).on('close', resolve);
        });
        ends.forEach((end) => end());
        if (signal?.aborted) throw aborted();
        if (code !== 0) throw new Error(reason ?? `The installer stopped with code ${code}`);
    } finally {
        signal?.removeEventListener('abort', cancel);
        process.removeListener('exit', cancel);
    }
}
