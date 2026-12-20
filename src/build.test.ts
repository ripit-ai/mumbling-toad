import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmpDir, tmpFile } from './storage/test-helpers.js';

const root = resolve(import.meta.dirname, '..');
// Inside the repo so the bundle's bare imports (crawlee, ink, ...) resolve from ./node_modules.
const cacheDir = join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const outDir = mkdtempSync(join(cacheDir, 'build-test-'));
let build: ReturnType<typeof spawnSync>;

// Never the real settings or database folders.
const home = tmpDir();
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, APPDATA: home, LOCALAPPDATA: home };

function runCli(args: string[]) {
    return spawnSync(process.execPath, [join(outDir, 'cli.js'), ...args], {
        cwd: outDir,
        encoding: 'utf8',
        timeout: 20_000,
        env,
    });
}

beforeAll(() => {
    build = spawnSync('pnpm', ['run', '--silent', 'build', '--out-dir', outDir], { cwd: root, encoding: 'utf8' });
}, 60_000);

afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
});

describe('production build', () => {
    it('runs `pnpm build` output: node dist/cli.js --help', () => {
        expect(build.status, String(build.stderr) + String(build.stdout)).toBe(0);
        const run = runCli(['--help']);
        expect(run.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND/);
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toMatch(/Usage/);
    });

    it('names a bad config file, without passing its control characters to the terminal', () => {
        const path = tmpFile('client.json');
        writeFileSync(path, JSON.stringify({ 'a\u001b]0;x\u0007': 1 }));
        const run = runCli(['https://e.com', '--headless', '--db', tmpFile(), '--config', path]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain(`${path}: unknown option "a\ufffd]0;x\ufffd"`);
        expect(run.stderr).not.toContain('\u001b');
        expect(run.stderr).not.toContain('\u0007');
    });

    it('prints the SchemaError message (no stack trace) for a foreign database', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec('create table other(x)');
        raw.exec('PRAGMA user_version = 2');
        raw.close();
        const before = readFileSync(p);
        const run = runCli(['--db', p, '--sessions']);
        expect(run.status).toBe(1);
        expect(run.stderr.trim()).toBe(`${p} is not a MumblingToad database`);
        expect(readFileSync(p)).toEqual(before);
    });
});
