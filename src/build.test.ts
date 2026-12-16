import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
// Inside the repo so the bundle's bare imports (crawlee, ink, ...) resolve from ./node_modules.
const cacheDir = join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const outDir = mkdtempSync(join(cacheDir, 'build-test-'));

afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
});

describe('production build', () => {
    it('runs `pnpm build` output: node dist/cli.js --help', () => {
        const build = spawnSync('pnpm', ['run', '--silent', 'build', '--out-dir', outDir], {
            cwd: root,
            encoding: 'utf8',
        });
        expect(build.status, build.stderr + build.stdout).toBe(0);

        const run = spawnSync(process.execPath, [join(outDir, 'cli.js'), '--help'], {
            cwd: outDir,
            encoding: 'utf8',
            timeout: 20_000,
        });
        expect(run.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND/);
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toMatch(/Usage/);
    }, 60_000);
});
