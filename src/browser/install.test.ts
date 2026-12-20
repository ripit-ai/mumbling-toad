import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHROMIUM_MISSING_MESSAGE } from '../crawler/renderer.js';
import { tmpDir, tmpFile } from '../storage/test-helpers.js';
import { browserFolder, installBrowser, parseProgress, probeBrowser, type InstallProgress } from './install.js';

/** A stand-in for Playwright's installer: runs `code` in Node. */
const script = (code: string): string[] => {
    const path = tmpFile('installer.cjs');
    writeFileSync(path, code);
    return [process.execPath, path];
};

describe('parseProgress', () => {
    it('reads the percentage and the size, and nothing else', () => {
        expect(parseProgress('|\u25a0\u25a0\u25a0\u25a0        |  40% of 114.3 MiB')).toEqual({ percent: 40, total: '114.3 MiB' });
        expect(parseProgress('\u001b[2m| 100% of 2.3 MiB\u001b[22m')).toEqual({ percent: 100, total: '2.3 MiB' });
        expect(parseProgress('Downloading Chrome Headless Shell 153.0')).toBeNull();
    });
});

describe('probeBrowser', () => {
    it('is ready when the browser starts', async () => {
        expect(await probeBrowser()).toEqual({ kind: 'ready' });
    }, 30_000);

    it('is missing when there is no browser', async () => {
        expect(await probeBrowser('/nonexistent/chrome')).toEqual({ kind: 'missing' });
        expect(CHROMIUM_MISSING_MESSAGE).toContain('--install-browser');
    });

    it('is broken, not missing, when the browser is there but does not start', async () => {
        const state = await probeBrowser(process.execPath);
        expect(state.kind).toBe('broken');
    }, 30_000);

    it('is missing when its download was cut short while unpacking, so that it is downloaded again', async () => {
        const folder = tmpDir();
        expect(await probeBrowser(process.execPath, folder)).toEqual({ kind: 'missing' });
        writeFileSync(join(folder, 'INSTALLATION_COMPLETE'), '');
        expect((await probeBrowser(process.execPath, folder)).kind).toBe('broken');
    }, 30_000);

    it('knows the folder Playwright marks as complete', () => {
        expect(existsSync(join(browserFolder()!, 'INSTALLATION_COMPLETE'))).toBe(true);
    });
});

describe('installBrowser', () => {
    it('reports the first download\u2019s progress in order, from output in any pieces', async () => {
        const seen: InstallProgress[] = [];
        await installBrowser({
            onProgress: (p) => seen.push(p),
            command: script(`
                const out = ['Downloading X\\n| 0% of 114.3 M', 'iB\\r|##| 50% of 114.3 MiB\\n', '|####| 100% of 114.3 MiB\\n| 0% of 2.3 MiB\\n| 100% of 2.3 MiB\\n'];
                (function next() { if (!out.length) return; process.stdout.write(out.shift(), () => setTimeout(next, 20)); })();`),
        });
        expect(seen.map((p) => p.percent)).toEqual([0, 50, 100]);
    });

    it('fails with the installer\u2019s reason, without its stack', async () => {
        const command = script(`
            console.error('Error: getaddrinfo ENOTFOUND cdn.playwright.dev\\n    at x (y.js:1:2)\\nFailed to install browsers\\nError: Failed to download X, caused by\\nError: Download failure, code=1\\n    at z (y.js:3:4)');
            process.exitCode = 1;`);
        await expect(installBrowser({ command })).rejects.toThrow(new Error('getaddrinfo ENOTFOUND cdn.playwright.dev'));
        await expect(installBrowser({ command: script('process.exitCode = 3') })).rejects.toThrow('The installer stopped with code 3');
    });

    it('names a full disk, which the installer prints in another form', async () => {
        const command = script(`
            console.error("[Error: ENOSPC: no space left on device, write] {\\n  errno: -28\\n}\\nError: Failed to download X, caused by\\nError: Download failure, code=1");
            process.exitCode = 1;`);
        await expect(installBrowser({ command })).rejects.toThrow(new Error('ENOSPC: no space left on device, write'));
    });

    it('ends the installer, and what it started, before it reports a cancel', async () => {
        const pids = tmpFile('pids');
        const stop = new AbortController();
        const install = installBrowser({
            signal: stop.signal,
            onProgress: () => stop.abort(),
            command: script(`
                const { fork } = require('node:child_process');
                if (process.argv[2]) setInterval(() => {}, 1000);
                else {
                    const child = fork(__filename, ['child']);
                    require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + child.pid);
                    child.on('spawn', () => console.log('| 10% of 1 MiB'));
                }`),
        });
        await expect(install).rejects.toMatchObject({ name: 'AbortError' });
        expect(existsSync(pids)).toBe(true);
        const alive = (pid: number) => {
            try {
                return process.kill(pid, 0);
            } catch {
                return false;
            }
        };
        const [parent, child] = readFileSync(pids, 'utf8').split(' ').map(Number);
        expect(alive(parent!)).toBe(false);
        await expect.poll(() => alive(child!)).toBe(false);
    });

    it('starts nothing when already cancelled', async () => {
        const ran = tmpFile('ran');
        const command = script(`require('node:fs').writeFileSync(${JSON.stringify(ran)}, '')`);
        await expect(installBrowser({ signal: AbortSignal.abort(), command })).rejects.toMatchObject({ name: 'AbortError' });
        expect(existsSync(ran)).toBe(false);
    });
});
