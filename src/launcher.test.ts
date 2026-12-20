import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tmpDir } from './storage/test-helpers.js';

const scripts = resolve(import.meta.dirname, '../scripts');
const windows = process.platform === 'win32';

/** A download's folder, its program replaced by one that prints its arguments and exits 7. */
function download(): string {
    const folder = join(tmpDir(), 'a b \u00e9');
    mkdirSync(join(folder, 'app', 'dist'), { recursive: true });
    writeFileSync(join(folder, 'app', 'package.json'), '{"type":"module"}');
    writeFileSync(join(folder, 'app', 'dist', 'cli.js'), 'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 7;');
    if (windows) {
        copyFileSync(process.execPath, join(folder, 'node.exe'));
        copyFileSync(join(scripts, 'launcher.cmd'), join(folder, 'mumbling-toad.cmd'));
        return join(folder, 'mumbling-toad.cmd');
    }
    symlinkSync(process.execPath, join(folder, 'node'));
    copyFileSync(join(scripts, 'launcher.sh'), join(folder, 'mumbling-toad'));
    chmodSync(join(folder, 'mumbling-toad'), 0o755);
    return join(folder, 'mumbling-toad');
}

const ARGS = ['x y', '--flag', '', 'https://e.com/?a=1&b=2'];
const run = (launcher: string, cwd = tmpDir(), env = process.env) => {
    const result = windows
        ? spawnSync([launcher, ...ARGS].map((a) => `"${a}"`).join(' '), { shell: true, encoding: 'utf8', cwd, env })
        : spawnSync(launcher, ARGS, { encoding: 'utf8', cwd, env });
    return { status: result.status, args: JSON.parse(result.stdout || 'null') as unknown, stderr: result.stderr };
};

describe('the download\u2019s launcher', () => {
    it('starts the program with its own Node, passing on arguments and the exit code', () => {
        expect(run(download())).toEqual({ status: 7, args: ARGS, stderr: '' });
    });

    it.skipIf(windows)('works through links, relative and chained', () => {
        const launcher = download();
        const bin = tmpDir();
        symlinkSync(relative(bin, launcher), join(bin, 'first'));
        symlinkSync('first', join(bin, 'toad'));
        expect(run(join(bin, 'toad'))).toEqual({ status: 7, args: ARGS, stderr: '' });
    });

    it.skipIf(windows)('works by a relative path when CDPATH is set', () => {
        const folder = dirname(download());
        const env = { ...process.env, CDPATH: `.:${dirname(folder)}` };
        expect(run(`${basename(folder)}/mumbling-toad`, dirname(folder), env)).toEqual({ status: 7, args: ARGS, stderr: '' });
    });
});
