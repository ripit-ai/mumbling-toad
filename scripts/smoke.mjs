/**
 * Checks a download as a person would use it: `node scripts/smoke.mjs <archive>`. Unpacks it, runs it with no
 * other Node to be found, crawls a local site, installs the browser and crawls with it.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';

const windows = process.platform === 'win32';
const archive = resolve(process.argv[2] ?? '');
const name = basename(archive).replace(/\.(tar\.gz|zip)$/, '');
const version = /^mumbling-toad-(.+)-[a-z]+-[a-z0-9]+$/.exec(name)?.[1];
if (!version) throw new Error(`Not a download: ${archive}`);

const work = mkdtempSync(join(tmpdir(), 'smoke test \u00e9 '));
const home = join(work, 'home');
mkdirSync(home);
const system = windows ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
// PowerShell is on every Windows PATH, and Crawlee reads the memory in use through it.
const path = windows ? `${system};${join(system, 'WindowsPowerShell', 'v1.0')}` : system;
const env = {
    PATH: path, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
    PLAYWRIGHT_BROWSERS_PATH: join(work, 'browsers'),
    ...(windows ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } : {}),
};

const run = (args) => new Promise((done, fail) => {
    const launcher = join(work, name, windows ? 'mumbling-toad.cmd' : 'mumbling-toad');
    const child = windows
        ? spawn([launcher, ...args].map((a) => `"${a}"`).join(' '), { shell: true, env, cwd: home })
        : spawn(launcher, args, { env, cwd: home });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', fail).on('close', (status) => {
        console.log(`$ mumbling-toad ${args.join(' ')}\n${output}`);
        if (status === 0) done(output);
        else fail(new Error(`exit code ${status}`));
    });
});
const check = (ok, what) => {
    if (!ok) throw new Error(`Failed: ${what}`);
    console.log(`ok: ${what}\n`);
};
/** Crawl the site and return the text of the one export. */
const crawl = async (options, what) => {
    const out = join(work, what);
    mkdirSync(out);
    writeFileSync(join(out, 'config.json'), JSON.stringify({ readSitemaps: false, requestDelayMs: 0, ...options }));
    await run([url, '--headless', '--config', join(out, 'config.json'), '--export', what, '--output-dir', out]);
    return readFileSync(join(out, readdirSync(out).find((f) => f.endsWith('.csv'))), 'utf8');
};

const site = createServer((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 404, { 'content-type': 'text/html' });
    res.end('<html lang="en"><head><title>Plain</title></head><body><p>We recieve mail</p><script>document.title = "Scripted"</script></body></html>');
});
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${site.address().port}/`;
try {
    execFileSync(windows ? join(system, 'tar.exe') : 'tar', ['-xf', archive, '-C', work]);
    check((await run(['--version'])).trim() === version, 'prints its version');
    check((await crawl({ spelling: true }, 'spelling')).includes('recieve,receive'), 'crawls and checks spelling');
    check((await run(['--install-browser'])).includes('The browser is installed.'), 'installs the browser');
    check((await crawl({ renderJs: true }, 'pages')).includes('Scripted'), 'renders JavaScript');
} finally {
    site.close();
    site.closeAllConnections();
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
