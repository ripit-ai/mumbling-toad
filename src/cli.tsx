import React from 'react';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { render } from 'ink';
import meow from 'meow';
import { App } from './app.js';
import { installFromCommandLine, requireBrowser } from './browser/command.js';
import { APP_VERSION } from './constants.js';
import { parseDebugLevel, type DebugLevel } from './debug-logger.js';
import { Store } from './storage/store.js';
import { SessionLockedError } from './storage/sessions.js';
import { defaultDbPath } from './storage/paths.js';
import { normalizeUrl, sanitizeForTerminal, validateUrl } from './utils.js';
import { resolveLaunch, UsageError, type LaunchPlan } from './sessions/launch.js';
import {
	hasPendingWork,
	SessionNotFoundError,
	sessionCounts,
} from './sessions/lifecycle.js';
import { formatSessionList } from './sessions/format.js';
import type { CrawlOptions } from './crawler/types.js';
import { personalConfigPath } from './config/paths.js';
import { prepareCredentials } from './credentials/prepare.js';
import { resolveCredentials, type Credentials } from './credentials/resolve.js';
import { resolveSettings, type Settings } from './config/settings.js';
import { resolveHeadless, type HeadlessSettings } from './headless/flags.js';
import { runHeadless, type HeadlessJob } from './headless/run.js';
import {
	createListSession, createSession, prepareRestart, prepareResume, type RuntimeOverrides,
} from './sessions/lifecycle.js';
import { describeUrlList, fetchSitemapUrls, loadUrlList, type LoadedList } from './sessions/url-list.js';

const cli = meow(`
	Usage
	  $ mumbling-toad [url]

	Options
	  --db <path>            Crawl database file (default: ${defaultDbPath()})
	  --list <source>        Crawl only the URLs of a list, following no links: a file
	                         (one URL per line), - (stdin, with --headless) or the URL
	                         of an XML sitemap
	  --config <file.json>   Crawl settings from a file (Options, s saves one), in
	                         place of your saved defaults
	  --auth <file.json>     Credentials for a site that needs them: headers, basic
	                         auth or a client certificate (see the README)
	  --sessions             List the sessions in the database and exit
	  --resume <id>          Continue a stopped or interrupted session
	  --restart <id>         Clear a session's data and crawl it again
	  --open <id>            View a session read-only (browse, export)
	  --delete-session <id>  Delete a session (asks y/N unless --yes)
	  --yes                  Don't ask for confirmation

	Headless mode (no interface; also when stdout is not a terminal)
	  --headless             Crawl without the interface: progress on stderr, a
	                         summary on stdout, exit code 0/1/2/130
	  --max-pages <n>        Max Pages for this run
	  --export <list>        Exports after the crawl, comma-separated: pages,
	                         issues, images, sitemaps, xml-sitemap, broken-links,
	                         redirects, issues-summary, custom,
	                         accessibility, structure, graphml,
	                         spelling, compare
	  --output-dir <dir>     Where exports go (default: the current directory)
	  --fail-on <priority>   Exit 2 if a page has an issue at this priority or
	                         above: high, medium or low
	  --compare-with <id>    Compare with session <id>, or "previous" (the last
	                         crawl of the same site); with --export compare
	  --fail-on-new <prio>   Exit 2 if the comparison has new issues at this
	                         priority or above: high, medium or low
	  --debug, -d [level]    Enable debug logging to ./mumbling-toad-debug.log
	                         Levels: debug, info, warning (default), error
	  --install-browser      Download the browser JavaScript rendering needs, and exit
	  --version              Show the version
	  --help                 Show help

	Examples
	  $ mumbling-toad
	  $ mumbling-toad https://example.com
	  $ mumbling-toad --db ./client.db --sessions
	  $ mumbling-toad --db ./client.db --resume 3
	  $ mumbling-toad --list redirect-map.txt
	  $ mumbling-toad https://example.com --headless --export pages,issues --fail-on high
`, {
	flags: {
		debug: {
			type: 'string',
			shortFlag: 'd',
		},
		db: { type: 'string' },
		list: { type: 'string' },
		installBrowser: { type: 'boolean' },
		sessions: { type: 'boolean' },
		// Ids are parsed as strings so a bare or non-numeric value is reported, not silently dropped.
		resume: { type: 'string' },
		restart: { type: 'string' },
		open: { type: 'string' },
		deleteSession: { type: 'string' },
		yes: { type: 'boolean' },
		headless: { type: 'boolean' },
		config: { type: 'string' },
		auth: { type: 'string' },
		maxPages: { type: 'string' },
		export: { type: 'string' },
		outputDir: { type: 'string' },
		failOn: { type: 'string' },
		compareWith: { type: 'string' },
		failOnNew: { type: 'string' },
	},
	importMeta: import.meta,
	version: APP_VERSION,
});

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

/** `undefined` when the flag is absent; NaN (rejected by resolveLaunch) unless it is all digits. */
function parseId(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	return /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
}

let resolvedDebugLevel: DebugLevel | undefined;

if (cli.flags.debug !== undefined) {
	// Flag was provided (either bare or with value)
	const debugInput = cli.flags.debug === '' ? 'warning' : cli.flags.debug;
	const parsed = parseDebugLevel(debugInput);

	if (parsed === null) {
		fail(`Invalid debug level: "${debugInput}". Valid levels: debug, info, warning, error`);
	}

	resolvedDebugLevel = parsed;
}

// meow reads `--list -` as an empty flag and a positional `-`: put the `-` back as the list.
const stdinList = cli.flags.list === '' && cli.input[0] === '-';
const listFlag = stdinList ? '-' : cli.flags.list;
const positional = stdinList ? cli.input.slice(1) : cli.input;
if (listFlag === '') fail('--list expects a file, - (stdin) or a sitemap URL');

let plan: LaunchPlan;
try {
	plan = resolveLaunch(positional, {
		list: listFlag,
		installBrowser: cli.flags.installBrowser,
		sessions: cli.flags.sessions,
		resume: parseId(cli.flags.resume),
		restart: parseId(cli.flags.restart),
		open: parseId(cli.flags.open),
		deleteSession: parseId(cli.flags.deleteSession),
		yes: cli.flags.yes,
	});
} catch (err) {
	if (err instanceof UsageError) fail(err.message);
	throw err;
}

if (plan.kind === 'install-browser') {
	process.exit(await installFromCommandLine(console.log, (line) => console.error(sanitizeForTerminal(line))));
}

if (plan.kind === 'new' && plan.url !== undefined) {
	const validation = validateUrl(plan.url);
	if (!validation.valid) fail(validation.error ?? 'Invalid URL');
}

const crawlRequested =
	(plan.kind === 'new' && (plan.url !== undefined || plan.list !== undefined)) ||
	plan.kind === 'resume' || plan.kind === 'restart' || plan.kind === 'open';
let headless: HeadlessSettings;
let settings: Settings;
const personalPath = personalConfigPath();
try {
	headless = resolveHeadless(cli.flags, process.stdout.isTTY === true, crawlRequested);
	if (headless.headless && plan.kind === 'new' && plan.url === undefined && plan.list === undefined) {
		throw new UsageError('Headless mode needs a URL, --list, --resume, --restart or --open');
	}
	settings = resolveSettings({ configPath: cli.flags.config, headless: headless.headless, launch: plan.kind, personalPath, authPath: cli.flags.auth });
} catch (err) {
	// A config file may come from someone else, and its keys are quoted in the message.
	if (err instanceof UsageError) fail(sanitizeForTerminal(err.message));
	throw err;
}
const newOptions: CrawlOptions = {
	...settings.options, ...(headless.maxPages !== null ? { maxPages: headless.maxPages } : {}),
};

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
	return Buffer.concat(chunks).toString('utf8');
}

let loadedList: LoadedList | undefined;
if (plan.kind === 'new' && plan.list !== undefined) {
	if (plan.list === '-' && !headless.headless) fail('--list - (stdin) needs --headless');
	try {
		const credentials = newOptions.auth ? resolveCredentials(newOptions.auth, null) : null;
		// Reading a sitemap may already send them.
		for (const line of credentials?.description ?? []) console.error(sanitizeForTerminal(line));
		loadedList = await loadUrlList(plan.list, {
			readStdin,
			fetchSitemapUrls: (url) => fetchSitemapUrls(url, newOptions.userAgent, { credentials }),
		});
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	}
	if (loadedList.urls.length === 0) fail(`No URLs in ${loadedList.source} (${describeUrlList(loadedList)})`);
}

const dbPath = cli.flags.db ?? defaultDbPath();
const notFound = (id: number) => `Session ${id} not found in ${dbPath}`;

// Only a new crawl may create the database file; listing or opening a missing file writes nothing.
if (plan.kind !== 'new' && !existsSync(dbPath)) {
	if (plan.kind === 'list') {
		console.log(`No sessions in ${dbPath}`);
		process.exit(0);
	}
	fail(notFound(plan.id));
}

let store: Store;
try {
	store = Store.open(dbPath);
} catch (err) {
	fail(err instanceof Error ? err.message : String(err));
}

function closeStore(): void {
	try {
		store.close();
	} catch {
		// Already closed by the app's shutdown path.
	}
}

function exitWith(code: number, message?: string): never {
	closeStore();
	if (message !== undefined) (code === 0 ? console.log : console.error)(message);
	process.exit(code);
}

/** Session errors become a message and exit 1; anything else is a bug and is rethrown. */
function sessionErrorMessage(err: unknown): string | undefined {
	if (err instanceof SessionNotFoundError) return notFound(err.sessionId);
	if (err instanceof SessionLockedError) return err.message;
	return undefined;
}

async function confirm(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = await rl.question(question);
		return /^y(es)?$/i.test(answer.trim());
	} finally {
		rl.close();
	}
}

try {
	if (plan.kind === 'list') {
		const sessions = store.sessions.list();
		if (sessions.length === 0) exitWith(0, `No sessions in ${dbPath}`);
		const { pages, queued } = sessionCounts(store);
		const listSizes = new Map(sessions.filter((s) => s.mode === 'list').map((s) => [s.id, store.lists.count(s.id)]));
		exitWith(0, formatSessionList(sessions, pages, queued, listSizes));
	} else if (plan.kind === 'delete') {
		const session = store.sessions.get(plan.id);
		if (!session) exitWith(1, notFound(plan.id));
		if (!plan.yes) {
			const pages = store.pages.count(plan.id);
			const ok = await confirm(`Delete session ${plan.id} (${sanitizeForTerminal(String(session.startUrl))}, ${pages} pages)? [y/N] `);
			if (!ok) exitWith(0, 'Not deleted.');
		}
		// Refuses a session another live process is crawling; the lock goes away with the row.
		store.sessions.acquireLock(plan.id);
		const warning = store.deleteSession(plan.id);
		if (warning) console.error(`Warning: ${sanitizeForTerminal(warning)}`);
		exitWith(0, `Deleted session ${plan.id}.`);
	} else if (plan.kind === 'open') {
		if (!store.sessions.get(plan.id)) exitWith(1, notFound(plan.id));
	} else if (plan.kind === 'resume') {
		const { id } = plan;
		const session = store.sessions.get(id);
		if (!session) exitWith(1, notFound(id));
		if (!hasPendingWork(store, id)) {
			(headless.headless ? console.error : console.log)(`Session ${id} has no pending URLs; opening read-only.`);
			plan = { kind: 'open', id };
		} else {
			// Refuse a session another live process is crawling before any screen is drawn. The app's
			// runtime-only Options step follows, then prepareResume (which re-takes this same-pid lock).
			store.sessions.acquireLock(id);
		}
	} else if (plan.kind === 'restart') {
		if (!store.sessions.get(plan.id)) exitWith(1, notFound(plan.id));
		store.sessions.acquireLock(plan.id);
	}
} catch (err) {
	const message = sessionErrorMessage(err);
	if (message === undefined) throw err;
	exitWith(1, message);
}

if (headless.headless) {
	process.exit(await runHeadlessCli());
}

/** The crawl's credentials, accepted by the site; null when it has none or nothing is crawled. */
async function headlessCredentials(onDescribe: (line: string) => void): Promise<Credentials | null> {
	if (plan.kind === 'new') {
		const listUrls = loadedList?.urls;
		return prepareCredentials({
			// A list's were described before it was read.
			...(listUrls ? {} : { onDescribe }), auth: newOptions.auth, startUrl: listUrls?.[0] ?? normalizeUrl(plan.url!), userAgent: newOptions.userAgent, ...(listUrls ? { listUrls } : {}),
		});
	}
	if (plan.kind !== 'resume' && plan.kind !== 'restart') return null;
	const session = store.sessions.get(plan.id)!;
	return prepareCredentials({
		onDescribe, auth: settings.authOverride ?? session.options.auth, startUrl: session.startUrl, userAgent: session.options.userAgent,
		...(session.mode === 'list' ? { listUrls: store.lists.urls(session.id) } : {}),
	});
}

/** The headless run: create or prepare the session, run it, and resolve with the exit code. */
async function runHeadlessCli(): Promise<number> {
	const out = (line: string) => process.stdout.write(`${line}\n`);
	const err = (line: string) => process.stderr.write(`${sanitizeForTerminal(line)}\n`);
	let sessionId: number;
	let mode: HeadlessJob['mode'];
	const baseline = headless.compareWith;
	if (typeof baseline === 'number') {
		if (!store.sessions.get(baseline)) {
			err(`--compare-with: ${notFound(baseline)}`);
			closeStore();
			return 1;
		}
		if ((plan.kind === 'resume' || plan.kind === 'restart' || plan.kind === 'open') && plan.id === baseline) {
			err('--compare-with names the session itself');
			closeStore();
			return 1;
		}
	}
	let credentials: Credentials | null;
	try {
		// Before anything is created, changed or (on a restart) deleted.
		const rendered = plan.kind === 'new' ? newOptions.renderJs
			: (plan.kind === 'resume' || plan.kind === 'restart') && store.sessions.get(plan.id)!.options.renderJs;
		if (rendered) await requireBrowser();
		credentials = await headlessCredentials(err);
		if (plan.kind === 'new') {
			if (loadedList) {
				err(`${describeUrlList(loadedList)} from ${loadedList.source}`);
				sessionId = createListSession(store, loadedList.urls, loadedList.source, newOptions).id;
			} else {
				sessionId = createSession(store, normalizeUrl(plan.url!), newOptions).id;
			}
			mode = 'new';
		} else if (plan.kind === 'resume' || plan.kind === 'restart') {
			// Only the runtime options change on a resume or restart; the scope stays as crawled.
			const overrides: RuntimeOverrides = settings.authOverride ? { auth: settings.authOverride } : {};
			for (const key of ['maxPages', 'maxConcurrency', 'requestDelayMs'] as const) {
				if (settings.fromFile[key] !== undefined) overrides[key] = settings.fromFile[key];
			}
			if (headless.maxPages !== null) overrides.maxPages = headless.maxPages;
			sessionId = (plan.kind === 'resume' ? prepareResume(store, plan.id, overrides) : prepareRestart(store, plan.id, overrides, err)).id;
			mode = 'resume';
		} else if (plan.kind === 'open') {
			sessionId = plan.id;
			mode = 'export-only';
		} else {
			return 1;
		}
	} catch (e) {
		if (plan.kind === 'resume' || plan.kind === 'restart') store.sessions.releaseLock(plan.id);
		const message = sessionErrorMessage(e);
		err(message ?? (e instanceof Error ? e.message : String(e)));
		closeStore();
		return 1;
	}
	const stop = new AbortController();
	const onSignal = () => stop.abort();
	process.once('SIGINT', onSignal);
	process.once('SIGTERM', onSignal);
	try {
		return await runHeadless({
			store, sessionId, mode, credentials, exports: headless.exports, outputDir: headless.outputDir, failOn: headless.failOn,
			stdout: out, stderr: err, signal: stop.signal, compareWith: headless.compareWith, failOnNew: headless.failOnNew,
		});
	} finally {
		closeStore();
	}
}

process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
const app = render(<App store={store} launch={plan} list={loadedList} settings={settings} personalPath={personalPath} debugLevel={resolvedDebugLevel} />);

app.waitUntilExit().then(() => {
	closeStore();
	process.stdout.write('\x1b[?1003l\x1b[?1006l');
	process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
});

process.on('exit', () => {
	try {
		process.stdout.write('\x1b[?1003l\x1b[?1006l');
	} catch {
		// The terminal may already be gone; nothing left to restore.
	}
});
