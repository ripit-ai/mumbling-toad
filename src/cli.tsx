#!/usr/bin/env node
import React from 'react';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { render } from 'ink';
import meow from 'meow';
import { App } from './app.js';
import { parseDebugLevel, type DebugLevel } from './debug-logger.js';
import { Store } from './storage/store.js';
import { SessionLockedError } from './storage/sessions.js';
import { defaultDbPath } from './storage/paths.js';
import { sanitizeForTerminal, validateUrl } from './utils.js';
import { resolveLaunch, UsageError, type LaunchPlan } from './sessions/launch.js';
import {
	hasPendingWork,
	prepareRestart,
	prepareResume,
	SessionNotFoundError,
	sessionCounts,
} from './sessions/lifecycle.js';
import { formatSessionList } from './sessions/format.js';

const cli = meow(`
	Usage
	  $ mumbling-toad [url]

	Options
	  --db <path>            Crawl database file (default: ${defaultDbPath()})
	  --sessions             List the sessions in the database and exit
	  --resume <id>          Continue a stopped or interrupted session
	  --restart <id>         Clear a session's data and crawl it again
	  --open <id>            View a session read-only (browse, export)
	  --delete-session <id>  Delete a session (asks y/N unless --yes)
	  --yes                  Don't ask for confirmation
	  --debug, -d [level]    Enable debug logging to ./mumbling-toad-debug.log
	                         Levels: debug, info, warning (default), error
	  --help                 Show help

	Examples
	  $ mumbling-toad
	  $ mumbling-toad https://example.com
	  $ mumbling-toad --db ./client.db --sessions
	  $ mumbling-toad --db ./client.db --resume 3
`, {
	flags: {
		debug: {
			type: 'string',
			shortFlag: 'd',
		},
		db: { type: 'string' },
		sessions: { type: 'boolean' },
		// Ids are parsed as strings so a bare or non-numeric value is reported, not silently dropped.
		resume: { type: 'string' },
		restart: { type: 'string' },
		open: { type: 'string' },
		deleteSession: { type: 'string' },
		yes: { type: 'boolean' },
	},
	importMeta: import.meta,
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

let plan: LaunchPlan;
try {
	plan = resolveLaunch(cli.input, {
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

if (plan.kind === 'new' && plan.url !== undefined) {
	const validation = validateUrl(plan.url);
	if (!validation.valid) fail(validation.error ?? 'Invalid URL');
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
		exitWith(0, formatSessionList(sessions, pages, queued));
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
		store.deleteSession(plan.id);
		exitWith(0, `Deleted session ${plan.id}.`);
	} else if (plan.kind === 'open') {
		if (!store.sessions.get(plan.id)) exitWith(1, notFound(plan.id));
	} else if (plan.kind === 'resume') {
		const { id } = plan;
		const session = store.sessions.get(id);
		if (!session) exitWith(1, notFound(id));
		if (!hasPendingWork(store, id)) {
			console.log(`Session ${id} has no pending URLs; opening read-only.`);
			plan = { kind: 'open', id };
		} else if (store.pages.countFetched(id) >= session.options.maxPages) {
			// Nothing could be fetched under the stored max pages (raising it comes with the Options step).
			console.log(`Session ${id} has reached its max pages (${sanitizeForTerminal(String(session.options.maxPages))}); opening read-only.`);
			plan = { kind: 'open', id };
		} else {
			prepareResume(store, id);
		}
	} else if (plan.kind === 'restart') {
		prepareRestart(store, plan.id);
	}
} catch (err) {
	const message = sessionErrorMessage(err);
	if (message === undefined) throw err;
	exitWith(1, message);
}

process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
const app = render(<App store={store} launch={plan} debugLevel={resolvedDebugLevel} />);

app.waitUntilExit().then(() => {
	closeStore();
	process.stdout.write('\x1b[?1003l\x1b[?1006l');
	process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
});

process.on('exit', () => {
	try {
		process.stdout.write('\x1b[?1003l\x1b[?1006l');
	} catch (e) {
	}
});
