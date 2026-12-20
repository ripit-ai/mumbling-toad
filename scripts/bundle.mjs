/**
 * Builds the download for the machine this runs on: release/mumbling-toad-<version>-<platform>.tar.gz (.zip on
 * Windows), one folder with the app, its production dependencies and the official Node binary.
 */
import { execFileSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';

/** The Node the tests run on. Change it here and in .github/workflows/ci.yml. */
const NODE_VERSION = '26.15.0';

const root = resolve(import.meta.dirname, '..');
const release = join(root, 'release');
const windows = process.platform === 'win32';
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const platform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform];
if (!platform) throw new Error(`No download is built for ${process.platform}`);
const name = `mumbling-toad-${version}-${platform}-${process.arch}`;
const folder = join(release, name);
const app = join(folder, 'app');

/** On Windows pnpm is a script, which only a shell runs. */
const pnpm = (args, cwd) => execFileSync('pnpm', args, { cwd, stdio: ['ignore', 2, 2], shell: windows });
/** Windows' own tar, which also reads and writes zip files. COPYFILE_DISABLE: no macOS metadata files. */
const tar = (args) => execFileSync(windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', args, {
    stdio: ['ignore', 2, 2], env: { ...process.env, COPYFILE_DISABLE: '1' },
});

rmSync(folder, { recursive: true, force: true });
mkdirSync(app, { recursive: true });

// The app.
rmSync(join(root, 'dist'), { recursive: true, force: true });
pnpm(['run', 'build'], root);
cpSync(join(root, 'dist'), join(app, 'dist'), { recursive: true });
const installFiles = ['pnpm-lock.yaml', 'pnpm-workspace.yaml'];
for (const file of ['package.json', ...installFiles]) copyFileSync(join(root, file), join(app, file));
pnpm(['install', '--prod', '--frozen-lockfile', '--config.node-linker=hoisted'], app);
for (const file of [...installFiles, 'node_modules/.bin', 'node_modules/.modules.yaml', 'node_modules/.pnpm-workspace-state-v1.json']) {
    rmSync(join(app, file), { recursive: true, force: true });
}

const files = readdirSync(app, { recursive: true, encoding: 'utf8' });
const links = files.filter((file) => lstatSync(join(app, file)).isSymbolicLink());
if (links.length > 0) throw new Error(`The app has links, which not every unpacker keeps: ${links.slice(0, 5).join(', ')}`);
if (!files.some((file) => /impit[^/\\]*\.node$/.test(file))) throw new Error('The native HTTP client was not installed');

// Node.
const nodeName = `node-v${NODE_VERSION}-${windows ? 'win' : process.platform}-${process.arch}`;
const nodeArchive = `${nodeName}.${windows ? 'zip' : 'tar.gz'}`;
const download = async (file) => {
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${file}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
};
const [sums, archive] = await Promise.all([download('SHASUMS256.txt'), download(nodeArchive)]);
const expected = sums.toString('utf8').split('\n').find((line) => line.endsWith(`  ${nodeArchive}`))?.split(' ')[0];
const actual = createHash('sha256').update(archive).digest('hex');
if (!expected || actual !== expected) throw new Error(`${nodeArchive}: checksum ${actual}, expected ${expected}`);
const unpacked = join(release, 'node');
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked);
writeFileSync(join(unpacked, nodeArchive), archive);
tar(['-xf', join(unpacked, nodeArchive), '-C', unpacked]);
const node = join(folder, windows ? 'node.exe' : 'node');
copyFileSync(join(unpacked, nodeName, windows ? 'node.exe' : 'bin/node'), node);
const nodeLicense = readFileSync(join(unpacked, nodeName, 'LICENSE'), 'utf8');
rmSync(unpacked, { recursive: true, force: true });

// Launcher and licences.
const launcher = join(folder, windows ? 'mumbling-toad.cmd' : 'mumbling-toad');
copyFileSync(join(root, 'scripts', windows ? 'launcher.cmd' : 'launcher.sh'), launcher);
if (!windows) for (const file of [node, launcher]) chmodSync(file, 0o755);
copyFileSync(join(root, 'LICENSE'), join(folder, 'LICENSE'));
writeFileSync(join(folder, 'THIRD-PARTY-LICENSES.txt'), thirdPartyLicenses());

const archiveName = `${name}.${windows ? 'zip' : 'tar.gz'}`;
rmSync(join(release, archiveName), { force: true });
tar([windows ? '-acf' : '-czf', join(release, archiveName), '-C', release, name]);
console.log(join(release, archiveName));

function thirdPartyLicenses() {
    const section = (title, text) => `${'='.repeat(80)}\n${title}\n${'='.repeat(80)}\n\n${text.trim()}\n\n`;
    const out = ['MumblingToad includes the software below, each under its own licence.\n\n', section(`Node.js ${NODE_VERSION}`, nodeLicense)];
    const packages = files
        .filter((file) => basename(file) === 'package.json' && /node_modules[/\\](@[^/\\]+[/\\])?[^/\\]+$/.test(dirname(file)))
        .sort();
    let apache = null;
    for (const file of packages) {
        const dir = dirname(join(app, file));
        const { name: pkg, version: v, license } = JSON.parse(readFileSync(join(app, file), 'utf8'));
        const texts = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|third-?party)/i.test(f) && lstatSync(join(dir, f)).isFile());
        const text = texts.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n');
        apache ??= /Apache License\s+Version 2\.0, January 2004[\s\S]*?END OF TERMS AND CONDITIONS/.exec(text)?.[0] ?? null;
        const none = `The package has no licence file.${license === 'Apache-2.0' ? ' The Apache License 2.0 is at the end of this file.' : ''}`;
        out.push(section(`${pkg} ${v} (${typeof license === 'string' ? license : 'see below'})`, text || none));
    }
    // Its terms ask that everyone who gets the software gets a copy, and some packages leave it out.
    if (!apache) throw new Error('No package has the text of the Apache License');
    out.push(section('Apache License 2.0', apache));
    if (!existsSync(join(app, 'node_modules')) || packages.length === 0) throw new Error('No packages found');
    return out.join('');
}
