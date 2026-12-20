import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installedBrowser, requireChromium } from './test-support/chromium.js';
import { APP_VERSION, DEFAULT_CRAWL_OPTIONS } from './constants.js';
import { createSession } from './sessions/lifecycle.js';
import { Store } from './storage/store.js';
import { tmpDir, tmpFile } from './storage/test-helpers.js';
import { seedPages } from './test-support/pages.js';
import { EXPORT_CHOICE_IDS } from './export/index.js';
import { startFixtureSite, type FixtureSite } from './test-support/fixture-site.js';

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
    build = spawnSync('pnpm', ['run', '--silent', 'build', '--out-dir', outDir], {
        // On Windows pnpm is a script, which only a shell runs.
        cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
    });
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

    it('prints its version', () => {
        const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
        const run = runCli(['--version']);
        expect([run.status, run.stdout]).toEqual([0, `${version}\n`]);
        expect(APP_VERSION).toBe(version);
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

describe('credentials from the command line', () => {
    const LOGIN = 'https://team.cloudflareaccess.com/cdn-cgi/access/login/staging';
    const SECRET = 'hunter2-the-secret';
    let site: FixtureSite;
    let secret = SECRET;
    const page = (body: string) => (req: { headers: Record<string, unknown> }) =>
        req.headers['cf-access-client-id'] === 'id' && req.headers['cf-access-client-secret'] === secret
            ? { body: `<html><body>${body}</body></html>` }
            : { status: 302, headers: { location: LOGIN } };
    beforeAll(async () => {
        site = await startFixtureSite({
            '/': page('<a href="/a">a</a><a href="/b">b</a>'), '/a': page('a'), '/b': page('b'),
            '/list.xml': (req) => page('')(req).status ? { status: 403 } : {
                headers: { 'content-type': 'application/xml' }, body: `<urlset><url><loc>${site.url}/a</loc></url></urlset>`,
            },
        });
    });
    afterAll(() => site.close());

    /** Not spawnSync: the site runs in this process. */
    const run = (args: string[], vars: Record<string, string> = {}) =>
        new Promise<{ status: number | null; output: string }>((done) => {
            const child = spawn(process.execPath, [join(outDir, 'cli.js'), '--headless', ...args], { cwd: outDir, env: { ...env, ...vars } });
            let output = '';
            child.stdout.on('data', (d) => (output += String(d)));
            child.stderr.on('data', (d) => (output += String(d)));
            child.on('close', (status) => done({ status, output }));
        });
    const json = (name: string, value: unknown) => {
        const path = tmpFile(name);
        writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
        return path;
    };
    const headers = (value: string) => ({ headers: { 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': value } });
    const config = (auth: unknown, more = {}) => json('client.json', { requestDelayMs: 0, readSitemaps: false, ...more, auth });
    /** Every byte written to a folder. */
    const bytes = (dir: string) => readdirSync(dir).map((f) => readFileSync(join(dir, f), 'latin1')).join('');
    const session = (db: string) => {
        const d = new DatabaseSync(db);
        try {
            return {
                session: d.prepare('SELECT status, options_json, stats_json FROM sessions').all(),
                pages: d.prepare('SELECT * FROM pages').all(), queue: d.prepare('SELECT * FROM queue').all(),
            };
        } finally {
            d.close();
        }
    };

    it('crawls with a referenced secret or a credentials file, which never leaves its place', async () => {
        for (const args of [['--config', config(headers('${CF_SECRET}'))], ['--auth', json('auth.json', headers(SECRET)), '--config', config(null)]]) {
            const dir = tmpDir();
            const { status, output } = await run([site.url, '--db', join(dir, 'c.db'), '--export', EXPORT_CHOICE_IDS.join(','), '--output-dir', dir, '--debug', 'debug', ...args], { CF_SECRET: SECRET });
            expect(output).toContain('finished: 3 pages');
            expect(status).toBe(0);
            expect(output).toContain('Credentials for');
            expect(readdirSync(dir).length).toBeGreaterThan(3);
            expect(bytes(dir) + output).not.toContain(SECRET);
        }
    }, 30_000);

    it('lets a secret in the config file through with a warning, and hides it from exports and output', async () => {
        const dir = tmpDir();
        const { status, output } = await run([site.url, '--db', tmpFile(), '--export', EXPORT_CHOICE_IDS.join(','), '--output-dir', dir, '--config', config(headers(SECRET))]);
        expect(status).toBe(0);
        expect(output).toContain('warning: Secrets written directly in the settings');
        expect(bytes(dir) + output).not.toContain(SECRET);
        expect(bytes(dir)).toContain('(hidden)');
    }, 30_000);

    it('creates no session when access is refused', async () => {
        const db = tmpFile();
        const { status, output } = await run([site.url, '--db', db, '--config', config(headers('${CF_SECRET}'))], { CF_SECRET: 'wrong' });
        expect(status).toBe(1);
        expect(output).toContain('Cloudflare Access');
        expect(session(db).session).toEqual([]);
    }, 30_000);

    it('reads the secret again on resume, and leaves the session alone when it fails', async () => {
        const db = tmpFile();
        const conf = config(headers('${CF_SECRET}'), { maxPages: 1 });
        expect((await run([site.url, '--db', db, '--config', conf], { CF_SECRET: SECRET })).status).toBe(0);
        const before = session(db);
        secret = 'rotated';
        try {
            for (const flag of ['--resume', '--restart']) {
                const refused = await run([flag, '1', '--db', db], { CF_SECRET: SECRET });
                expect([refused.status, refused.output]).toEqual([1, expect.stringContaining('Cloudflare Access')]);
                const unset = await run([flag, '1', '--db', db]);
                expect([unset.status, unset.output]).toEqual([1, expect.stringContaining('CF_SECRET is not set')]);
                expect(session(db)).toEqual(before);
            }
            const resumed = await run(['--resume', '1', '--db', db, '--max-pages', '2'], { CF_SECRET: 'rotated' });
            expect(resumed.output).toContain('finished: 2 pages');
            const auth = json('auth.json', headers('rotated'));
            const withFile = await run(['--resume', '1', '--db', db, '--max-pages', '3', '--auth', auth]);
            expect(withFile.output).toContain('finished: 3 pages');
            expect(JSON.parse((session(db).session[0] as { options_json: string }).options_json).auth).toEqual({ file: auth });
        } finally {
            secret = SECRET;
        }
    }, 60_000);

    it('needs hosts for a list, and uses them for its sitemap', async () => {
        const list = ['--list', `${site.url}/list.xml`, '--config', config(null)];
        const without = await run([...list, '--db', tmpFile(), '--auth', json('auth.json', headers(SECRET))]);
        expect([without.status, without.output]).toEqual([1, expect.stringContaining('"hosts"')]);
        const { output } = await run([...list, '--db', tmpFile(), '--auth', json('auth.json', { ...headers(SECRET), hosts: [site.url] })]);
        expect(output).toContain('finished: 1 page');
        expect(output.match(/Credentials for /g)).toHaveLength(1);
        const gone = await run(['--list', `${site.url}/gone.xml`, '--config', config(null), '--db', tmpFile(), '--auth', json('auth.json', { ...headers(SECRET), hosts: [site.url] })]);
        expect([gone.status, gone.output]).toEqual([1, expect.stringContaining(`Credentials for ${site.url}`)]);
    }, 30_000);

    it('names a missing credentials file before anything is created', () => {
        const db = tmpFile();
        const missing = runCli(['https://e.com', '--headless', '--db', db, '--auth', '/nope/missing.json']);
        expect([missing.status, missing.stderr]).toEqual([1, expect.stringContaining(`${resolve('/nope/missing.json')}: file not found`)]);
        expect(existsSync(db)).toBe(false);
        expect(runCli(['--help']).stdout).toContain('--auth <file.json>');
    });
});

describe('spelling from the command line', () => {
    it('finds its dictionaries from the built program', async () => {
        const site = await startFixtureSite({ '/': { body: '<html lang="en"><title>T</title><body><p>We recieve mail</p></body></html>' } });
        const config = tmpFile('spelling.json');
        writeFileSync(config, JSON.stringify({ spelling: true, readSitemaps: false, requestDelayMs: 0 }));
        const dir = tmpDir();
        const child = spawn(process.execPath, [join(outDir, 'cli.js'), `${site.url}/`, '--headless', '--db', tmpFile(), '--config', config, '--export', 'spelling', '--output-dir', dir], { cwd: outDir, env });
        let output = '';
        child.stdout.on('data', (d) => (output += String(d)));
        child.stderr.on('data', (d) => (output += String(d)));
        const status = await new Promise((done) => child.on('close', done));
        await site.close();
        expect(status, output).toBe(0);
        expect(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8')).toContain('recieve,receive,1,1,en,');
    }, 60_000);
});

describe('the browser from the command line', () => {
    const config = (options: object) => {
        const path = tmpFile('render.json');
        writeFileSync(path, JSON.stringify({ renderJs: true, readSitemaps: false, requestDelayMs: 0, ...options }));
        return path;
    };
    const cli = (args: string[], browsers: string) =>
        spawnSync(process.execPath, [join(outDir, 'cli.js'), ...args], { cwd: outDir, encoding: 'utf8', env: { ...env, PLAYWRIGHT_BROWSERS_PATH: browsers } });

    it('--install-browser says so when there is nothing to do, and stands alone', () => {
        const run = cli(['--install-browser'], installedBrowser().folder);
        expect([run.status, run.stdout]).toEqual([0, 'The browser is already installed.\n']);
        for (const [args, message] of [[['https://e.com'], "A URL can't be combined with --install-browser"], [['--sessions'], 'Use only one of --install-browser, --sessions']] as const) {
            const refused = cli(['--install-browser', ...args], installedBrowser().folder);
            expect([refused.status, refused.stderr.trim()]).toEqual([1, message]);
        }
    });

    it('--headless without the browser stops before a session is created or cleared', () => {
        const db = tmpFile();
        const fresh = cli(['https://e.com', '--headless', '--db', db, '--config', config({})], tmpDir());
        expect([fresh.status, fresh.stderr]).toEqual([1, expect.stringContaining('--install-browser')]);
        const store = Store.open(db);
        try {
            expect(store.sessions.list()).toEqual([]);
            const { id } = createSession(store, 'https://e.com/', { ...DEFAULT_CRAWL_OPTIONS, renderJs: true });
            store.sessions.update(id, { status: 'stopped' });
            seedPages(store, id, 2);
            const restart = cli(['--headless', '--db', db, '--restart', String(id)], tmpDir());
            expect([restart.status, restart.stderr]).toEqual([1, expect.stringContaining('--install-browser')]);
            expect(store.pages.count(id)).toBe(2);
            expect(store.sessions.get(id)?.ownerPid).toBeNull();
            // Browsing and exporting need no browser.
            expect(cli(['--headless', '--db', db, '--open', String(id)], tmpDir()).status).toBe(0);
        } finally {
            store.close();
        }
    });
});

describe('accessibility from the command line', () => {
    beforeAll(requireChromium);

    it('runs axe-core from the built program and exports what it found', async () => {
        const site = await startFixtureSite({ '/': { body: '<html lang="en"><title>T</title><main><h1>T</h1><p style="color:#aaa;background:#fff">Faint</p></main></html>' } });
        const config = tmpFile('a11y.json');
        writeFileSync(config, JSON.stringify({ renderJs: true, accessibility: true, readSitemaps: false, requestDelayMs: 0 }));
        const dir = tmpDir();
        const child = spawn(process.execPath, [join(outDir, 'cli.js'), `${site.url}/`, '--headless', '--db', tmpFile(), '--config', config, '--export', 'accessibility', '--output-dir', dir], {
            // The test's home has no browsers.
            cwd: outDir, env: { ...env, PLAYWRIGHT_BROWSERS_PATH: installedBrowser().folder },
        });
        let output = '';
        child.stdout.on('data', (d) => (output += String(d)));
        child.stderr.on('data', (d) => (output += String(d)));
        const status = await new Promise((done) => child.on('close', done));
        await site.close();
        expect(status, output).toBe(0);
        const [file] = readdirSync(dir);
        expect(readFileSync(join(dir, file!), 'utf8')).toMatch(/color-contrast,serious,.*Faint.*,axe,/);
    }, 60_000);
});
