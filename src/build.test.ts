import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmpFile } from './storage/test-helpers.js';

const root = resolve(import.meta.dirname, '..');
// Inside the repo so the bundle's bare imports (crawlee, ink, ...) resolve from ./node_modules.
const cacheDir = join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const outDir = mkdtempSync(join(cacheDir, 'build-test-'));
let build: ReturnType<typeof spawnSync>;

function runCli(args: string[]) {
    return spawnSync(process.execPath, [join(outDir, 'cli.js'), ...args], {
        cwd: outDir,
        encoding: 'utf8',
        timeout: 20_000,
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
