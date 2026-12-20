import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.js';
import { DEFAULT_CRAWL_OPTIONS } from './constants.js';
import { SqliteRequestManager } from './crawler/request-manager.js';
import type { CrawlOptions } from './crawler/types.js';
import { createListSession, createSession } from './sessions/lifecycle.js';
import { Store } from './storage/store.js';
import { tmpDir, tmpFile } from './storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from './test-support/fixture-site.js';
import { makeNewPage, makeSession, seedPages } from './test-support/pages.js';

/** A TTY-like stdout that keeps the last frame Ink wrote. */
class FakeStdout extends EventEmitter {
    columns = 120;
    rows = 30;
    isTTY = true;
    lastFrame = '';
    write = (frame: string): boolean => {
        this.lastFrame = frame;
        return true;
    };
}

/** A TTY-like stdin that Ink reads through `readable` events. */
class FakeStdin extends EventEmitter {
    isTTY = true;
    private data: string | null = null;
    write(data: string): void {
        this.data = data;
        this.emit('readable');
        this.emit('data', data);
    }
    read = (): string | null => {
        const { data } = this;
        this.data = null;
        return data;
    };
    setEncoding(): void {}
    setRawMode(): void {}
    resume(): void {}
    pause(): void {}
    ref(): void {}
    unref(): void {}
}

/** Long enough for a key to be handled and drawn; CI machines are slower. */
const tick = () => new Promise((resolve) => setTimeout(resolve, process.env['CI'] ? 150 : 50));

describe('App text input ownership', () => {
    let store: Store;
    beforeEach(() => {
        // The app writes mouse-mode escapes straight to process.stdout.
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
    });
    afterEach(() => {
        vi.restoreAllMocks();
        store.close();
    });

    it('sends q, e and a to the search box, not to the app keys', async () => {
        const id = makeSession(store);
        seedPages(store, id, 3);
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: 'open', id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        try {
            await tick();
            expect(stdout.lastFrame).toContain('[1] Pages');
            stdin.write('/');
            await tick();
            for (const ch of 'qea') {
                stdin.write(ch);
                await tick();
            }
            // Still on the table (q would have gone back to the URL prompt), with the text echoed.
            expect(stdout.lastFrame).not.toContain('SEO Crawler Target');
            expect(stdout.lastFrame).not.toContain('Exported to');
            expect(stdout.lastFrame).toContain('/qea');
            stdin.write('\r');
            await tick();
            expect(stdout.lastFrame).toContain('filter: "qea"');
            expect(stdout.lastFrame).toContain('No pages');
            // The search box is closed: app keys work again.
            stdin.write('x');
            await tick();
            expect(stdout.lastFrame).not.toContain('filter:');
            stdin.write('q');
            await tick();
            expect(stdout.lastFrame).toContain('SEO Crawler Target');
        } finally {
            app.unmount();
        }
    });

    it('ignores app keys while the filter menu is open and applies the chosen filter', async () => {
        const id = makeSession(store);
        seedPages(store, id, 3);
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: 'open', id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        try {
            await tick();
            stdin.write('F');
            await tick();
            expect(stdout.lastFrame).toContain('Non-indexable');
            stdin.write('q');
            await tick();
            expect(stdout.lastFrame).not.toContain('SEO Crawler Target');
            stdin.write('\u001b[B'); // ↓ to 2xx
            await tick();
            stdin.write('\r');
            await tick();
            expect(stdout.lastFrame).toContain('filter: 2xx');
        } finally {
            app.unmount();
        }
    });
});

describe('App Issues view', () => {
    let store: Store;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
    });
    afterEach(() => {
        vi.restoreAllMocks();
        store.close();
    });

    const renderApp = (id: number) => {
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: 'open', id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        const press = async (key: string) => {
            stdin.write(key);
            await tick();
        };
        return { stdout, app, press };
    };

    it('lists issues with the selected one explained, and Enter drills into the pages that have it', async () => {
        const id = makeSession(store);
        seedPages(store, id, 3);
        store.pages.upsert(id, makeNewPage('https://e.com/gone', { statusCode: 404, fetchStatus: 'http-error' }));
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('2');
            const frame = stdout.lastFrame;
            expect(frame).toContain('4xx client error');
            expect(frame).toContain('H1 missing');
            expect(frame).toContain('Response codes');
            // The first row (high priority) is selected: its description and fix are in the footer.
            expect(frame).toContain('Fix: Restore the page');
            await press('\u001b[B');
            expect(stdout.lastFrame).not.toContain('Fix: Restore the page');
            await press('\u001b[A');
            await press('\r');
            expect(stdout.lastFrame).toContain('filter: 4xx client error');
            expect(stdout.lastFrame).toContain('Crawled Pages · 1 of 4 match');
            expect(stdout.lastFrame).toContain('/gone');
            // Page detail: Fields → Issues lists the page's issues with their detail.
            await press('\r');
            expect(stdout.lastFrame).toContain('Page Details');
            await press('\t');
            expect(stdout.lastFrame).toContain('4xx client error:');
            expect(stdout.lastFrame).toContain('404');
        } finally {
            app.unmount();
        }
    });

    it('4 shows the Custom view: a column per rule, F filters to a rule\u2019s hits, Enter opens the page', async () => {
        const id = makeSession(store, 'https://e.com/', { customSearch: ['GTM: contains gtm'], customExtraction: ['Price: text .p'] });
        store.pages.upsert(id, makeNewPage('https://e.com/with', { custom: { GTM: 1, Price: '$9.99' } }));
        store.pages.upsert(id, makeNewPage('https://e.com/without', { custom: { GTM: 0, Price: '' } }));
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('4');
            const frame = stdout.lastFrame;
            expect(frame).toContain('[4] Custom');
            expect(frame).toContain('Custom · 2');
            expect(frame).toContain('GTM');
            expect(frame).toContain('found (1)');
            expect(frame).toContain('missing');
            expect(frame).toContain('$9.99');
            await press('F');
            expect(stdout.lastFrame).toContain('GTM hits');
            await press('\u001b[B');
            await press('\r');
            expect(stdout.lastFrame).toContain('Custom · 1 of 2');
            expect(stdout.lastFrame).not.toContain('/without');
            await press('\r');
            expect(stdout.lastFrame).toContain('Page Details');
            expect(stdout.lastFrame).toContain('https://e.com/with');
        } finally {
            app.unmount();
        }
    });

    it('C then Enter compares with the previous session in the Compare view, and F chooses what it lists', async () => {
        const base = makeSession(store);
        store.pages.upsert(base, makeNewPage('https://e.com/gone'));
        store.pages.upsert(base, makeNewPage('https://e.com/kept', { title: 'Old title here' }));
        store.sessions.update(base, { status: 'finished' });
        const id = makeSession(store);
        store.pages.upsert(id, makeNewPage('https://e.com/kept', { title: 'New title here' }));
        store.pages.upsert(id, makeNewPage('https://e.com/fresh'));
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('C');
            expect(stdout.lastFrame).toContain(`#${base}`);
            expect(stdout.lastFrame).toContain('previous');
            await press('\r');
            const frame = stdout.lastFrame;
            expect(frame).toContain('[5] Compare');
            expect(frame).toContain(`Compared with #${base}: +1 added · −1 removed · 1 changed`);
            expect(frame).toContain('/fresh');
            expect(frame).toContain('/gone');
            expect(frame).toContain('title');
            await press('F');
            await press('\u001b[B');
            await press('\r');
            expect(stdout.lastFrame).not.toContain('/gone');
        } finally {
            app.unmount();
        }
    });

    it('5 without a baseline opens the session menu', async () => {
        const base = makeSession(store);
        store.sessions.update(base, { status: 'finished' });
        const id = makeSession(store);
        seedPages(store, id, 2);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('5');
            expect(stdout.lastFrame).toContain('Compare with');
            expect(stdout.lastFrame).toContain(`#${base}`);
        } finally {
            app.unmount();
        }
    });

    it('4 without custom rules says how to add them', async () => {
        const id = makeSession(store);
        seedPages(store, id, 2);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('4');
            expect(stdout.lastFrame).toContain('No custom search or extraction rules');
        } finally {
            app.unmount();
        }
    });

    it('lists images, explains the selected one, and Enter drills into the pages that show it', async () => {
        const id = makeSession(store);
        seedPages(store, id, 3);
        const pageUrls = store.pages.window(id, 0, 10).map((p) => p.url);
        const img = (url: string, alt: string | null) => ({ url, alt, hasWidth: true, hasHeight: true, position: 0 });
        store.images.replaceForPage(id, pageUrls[0]!, [img('https://e.com/logo.png', 'Company logo'), img('https://e.com/hero.jpg', null)]);
        store.images.replaceForPage(id, pageUrls[2]!, [img('https://e.com/logo.png', '')]);
        store.images.upsertResource(id, {
            url: 'https://e.com/logo.png', statusCode: 200, fetchStatus: 'non-html', errorMessage: null, contentType: 'image/png',
            sizeBytes: 150 * 1024, responseTimeMs: 1, redirectUrl: null, crawledAt: 1,
        });
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            // Images never show in the Pages view.
            expect(stdout.lastFrame).not.toContain('logo.png');
            await press('3');
            const frame = stdout.lastFrame;
            expect(frame).toContain('[3] Images');
            expect(frame).toContain('Images · 2');
            expect(frame).toContain('150 KB');
            expect(frame).toContain('Not fetched');
            expect(frame).toContain('Alt: Company logo');
            await press('\u001b[B');
            expect(stdout.lastFrame).toContain('No alt text');
            await press('\u001b[A');
            await press('\r');
            expect(stdout.lastFrame).toContain('filter: Image https://e.com/logo.p');
            expect(stdout.lastFrame).toContain('Crawled Pages · 2 of 3 match');
            await press('x');
            expect(stdout.lastFrame).not.toContain('filter:');
        } finally {
            app.unmount();
        }
    });

    it('says there is nothing to show when no page has an issue', async () => {
        const id = makeSession(store);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('2');
            expect(stdout.lastFrame).toContain('No issues found (run a crawl, or press a to analyze)');
        } finally {
            app.unmount();
        }
    });
});

describe('App exports', () => {
    let store: Store;
    let dir: string;
    let cwd: string;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
        // Exports go to the working directory: a temp one, so the repo isn't littered.
        cwd = process.cwd();
        dir = tmpDir();
        process.chdir(dir);
    });
    afterEach(() => {
        process.chdir(cwd);
        vi.restoreAllMocks();
        store.close();
    });

    const renderApp = (id: number) => {
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: 'open', id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        const press = async (key: string) => {
            stdin.write(key);
            await tick();
        };
        return { stdout, app, press };
    };
    /** The one file in the temp cwd ending in `suffix`, as lines. */
    const exported = (suffix: string): { name: string; lines: string[] } => {
        const names = readdirSync(dir).filter((n) => n.endsWith(suffix));
        expect(names).toHaveLength(1);
        return { name: names[0]!, lines: readFileSync(join(dir, names[0]!), 'utf8').trim().split('\n') };
    };
    const seed = (id: number) => {
        seedPages(store, id, 3);
        store.pages.upsert(id, makeNewPage('https://e.com/gone', { statusCode: 404, fetchStatus: 'http-error' }));
        store.links.replaceFrom(id, 'https://e.com/p0', [
            { toUrl: 'https://e.com/gone', type: 'hyperlink', anchor: 'Gone', rel: '', nofollow: false, isInternal: true, position: 0 },
        ]);
    };

    it('E → Broken links CSV writes the broken links report', async () => {
        const id = makeSession(store);
        seed(id);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('E');
            expect(stdout.lastFrame).toContain('Issues summary (Markdown)');
            for (let i = 0; i < 5; i++) await press('\u001b[B'); // ↓ ×5 to Broken links CSV
            await press('\r');
            const { name, lines } = exported('-broken-links.csv');
            expect(lines).toEqual(['source,target,anchor,status', 'https://e.com/p0,https://e.com/gone,Gone,404']);
            expect(stdout.lastFrame).toContain(`Exported to ${name}`);
            expect(stdout.lastFrame).not.toContain('Issues summary (Markdown)');
        } finally {
            app.unmount();
        }
    });

    it('e in Pages with a filter exports only the filtered rows and names their count, buffered rows included', async () => {
        const id = makeSession(store);
        seed(id);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('F');
            for (let i = 0; i < 3; i++) await press('\u001b[B'); // ↓↓↓ to 4xx
            await press('\r');
            expect(stdout.lastFrame).toContain('filter: 4xx');
            await press('e');
            const first = exported('.csv');
            expect(first.lines).toHaveLength(2);
            expect(first.lines[1]).toContain('https://e.com/gone');
            expect(stdout.lastFrame).toContain(`Exported 1 row to ${first.name}`);

            // A crawl's pending write: the flash counts what the file holds.
            store.buffer.enqueue(() => {
                store.pages.upsert(id, makeNewPage('https://e.com/gone2', { statusCode: 410, fetchStatus: 'http-error' }));
            });
            await new Promise((resolve) => setTimeout(resolve, 1100)); // a new file name (one-second resolution)
            await press('e');
            const names = readdirSync(dir).filter((n) => n.endsWith('.csv') && n !== first.name);
            expect(names).toHaveLength(1);
            expect(readFileSync(join(dir, names[0]!), 'utf8').trim().split('\n')).toHaveLength(3);
            expect(stdout.lastFrame).toContain(`Exported 2 rows to ${names[0]}`);
        } finally {
            app.unmount();
        }
    });

    it('e in the Issues view writes the issues CSV', async () => {
        const id = makeSession(store);
        seed(id);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('2');
            await press('e');
            const { name, lines } = exported('-issues.csv');
            expect(lines[0]).toBe('issue_id,type,priority,category,issue,url,detail');
            expect(lines).toContain('response-4xx,issue,high,response,4xx client error,https://e.com/gone,404');
            expect(stdout.lastFrame).toContain(`Exported to ${name}`);
            expect(readdirSync(dir).filter((n) => n.endsWith('.json'))).toEqual([]);
        } finally {
            app.unmount();
        }
    });

    it('e in the Structure view writes the structure page', async () => {
        const id = makeSession(store);
        seed(id);
        const { stdout, app, press } = renderApp(id);
        try {
            await tick();
            await press('6');
            await press('e');
            const [name] = readdirSync(dir);
            expect(name).toMatch(/-structure\.html$/);
            expect(stdout.lastFrame).toContain(`Exported to ${name}`);
        } finally {
            app.unmount();
        }
    });
});

describe('App terminal resize', () => {
    let store: Store;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
    });
    afterEach(() => {
        vi.restoreAllMocks();
        store.close();
    });

    // eslint-disable-next-line no-control-regex -- strips ANSI escapes to measure a line's visible width
    const visibleWidth = (line: string) => line.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '').length;

    /**
     * Every view, reached without a crawl running (so nothing else re-renders the app): how to get there,
     * whether it fills the terminal's height, and whether it shows the too-narrow notice below 100 columns.
     */
    const VIEWS: { name: string; kind: 'open' | 'resume'; keys: string[]; fills: boolean; narrowNotice: boolean }[] = [
        { name: 'Pages', kind: 'open', keys: [], fills: true, narrowNotice: true },
        { name: 'Issues', kind: 'open', keys: ['2'], fills: true, narrowNotice: true },
        { name: 'Images', kind: 'open', keys: ['3'], fills: true, narrowNotice: true },
        { name: 'Custom', kind: 'open', keys: ['4'], fills: true, narrowNotice: true },
        { name: 'Compare', kind: 'open', keys: ['5'], fills: true, narrowNotice: true },
        { name: 'page detail', kind: 'open', keys: ['\r'], fills: true, narrowNotice: true },
        { name: 'console', kind: 'open', keys: ['c'], fills: true, narrowNotice: true },
        { name: 'filter menu', kind: 'open', keys: ['F'], fills: true, narrowNotice: true },
        { name: 'export menu', kind: 'open', keys: ['E'], fills: true, narrowNotice: true },
        { name: 'search box', kind: 'open', keys: ['/'], fills: true, narrowNotice: true },
        { name: 'read-only Options', kind: 'open', keys: ['o'], fills: false, narrowNotice: true },
        { name: 'URL prompt', kind: 'open', keys: ['q'], fills: false, narrowNotice: false },
        { name: 'sessions screen', kind: 'open', keys: ['q', '\u0013'], fills: false, narrowNotice: false },
        { name: 'prompt Options', kind: 'open', keys: ['q', '\u000f'], fills: false, narrowNotice: false },
        { name: 'runtime-only Options (resume)', kind: 'resume', keys: [], fills: false, narrowNotice: false },
    ];

    it.each(VIEWS)('re-renders the $name view for the new size when no crawl is running', async (view) => {
        const id = makeSession(store);
        seedPages(store, id, 40);
        // More sessions than fit, so the sessions screen's list depends on the height.
        for (let i = 0; i < 30; i++) makeSession(store);
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: view.kind, id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        const lines = () => stdout.lastFrame.split('\n');
        // Ink redraws the old tree at the new size first; the app's own re-render follows. Wait for it rather
        // than for a fixed time, which a loaded machine can outlast.
        const resize = (columns: number, rows: number) => {
            stdout.columns = columns;
            stdout.rows = rows;
            stdout.emit('resize');
        };
        const settle = (check: () => void) => vi.waitFor(check, { timeout: 2000, interval: 20 });
        /** Wait until no frame has been written for a few polls (a view may take a second render, e.g. the table's scroll). */
        const stable = async () => {
            let last = stdout.lastFrame;
            for (let same = 0, polls = 0; same < 3 && polls < 100; polls++) {
                await new Promise((resolve) => setTimeout(resolve, 20));
                if (stdout.lastFrame === last) same++;
                else [last, same] = [stdout.lastFrame, 0];
            }
        };
        const expectFits = (columns: number, rows: number) => {
            expect(lines().length).toBeLessThanOrEqual(rows);
            if (view.fills) expect(lines()).toHaveLength(rows);
            expect(Math.max(...lines().map(visibleWidth))).toBeLessThanOrEqual(columns);
        };
        try {
            await tick();
            for (const key of view.keys) {
                stdin.write(key);
                await tick();
            }
            const before = stdout.lastFrame;
            resize(160, 50);
            await settle(() => {
                expect(stdout.lastFrame).not.toBe(before);
                expectFits(160, 50);
            });
            resize(120, 20);
            await settle(() => expectFits(120, 20));
            if (view.narrowNotice) {
                // Pages/Second is measured against the clock, so it moves between any two frames.
                const frame = () => stdout.lastFrame.replace(/Pages\/Second:\s+[\d.]+/, 'Pages/Second: #');
                await stable();
                const shown = frame();
                resize(80, 20);
                await settle(() => expect(stdout.lastFrame).toContain('Terminal too narrow (80 columns)'));
                // Widening again comes back to the same view, its state kept.
                resize(120, 20);
                await settle(() => expect(frame()).toBe(shown));
            }
        } finally {
            app.unmount();
        }
    });
});

describe('App list mode', () => {
    let store: Store;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
    });
    afterEach(() => {
        vi.restoreAllMocks();
        store.close();
    });

    const renderApp = (props: Partial<React.ComponentProps<typeof App>> = {}) => {
        const stdout = new FakeStdout();
        const stdin = new FakeStdin();
        const app = render(React.createElement(App, { store, launch: { kind: 'new' }, ...props }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        return { stdout, stdin, app };
    };

    const until = async (cond: () => boolean) => {
        for (let i = 0; i < 100 && !cond(); i++) await tick();
        expect(cond()).toBe(true);
    };

    it('starts a list crawl when the prompt is given the path of a list file', async () => {
        const site = await startFixtureSite({ '/a': { body: '<title>a</title>' }, '/b': { body: '<title>b</title>' } });
        const path = tmpFile();
        writeFileSync(path, `${site.url}/a\n# note\n${site.url}/b\n`);
        const { stdin, app } = renderApp();
        await tick();
        stdin.write(path);
        await tick();
        stdin.write('\r');
        await until(() => store.sessions.list().length === 1);
        const session = store.sessions.list()[0]!;
        expect(session).toMatchObject({ mode: 'list', listSource: basename(path) });
        expect(store.lists.count(session.id)).toBe(2);
        app.unmount();
        await site.close();
    });

    it('says so at the prompt when the list file has no URLs', async () => {
        const path = tmpFile();
        writeFileSync(path, '# nothing here\n');
        const { stdin, stdout, app } = renderApp();
        await tick();
        stdin.write(path);
        await tick();
        stdin.write('\r');
        await until(() => stdout.lastFrame.includes('No URLs in'));
        expect(store.sessions.list()).toEqual([]);
        app.unmount();
    });

    it('forgets the list once back at the prompt: the next URL is a normal crawl', async () => {
        const site = await startFixtureSite({ '/': { body: '<title>home</title>' }, '/a': { body: '<title>a</title>' } });
        const { stdin, app } = renderApp({ list: { urls: [`${site.url}/a`], invalid: 0, duplicates: 0, overLimit: 0, source: 'urls.txt' } });
        await until(() => store.sessions.list().length === 1);
        await tick();
        stdin.write('q');
        await tick();
        stdin.write(`${site.url}/`);
        await tick();
        stdin.write('\r');
        await until(() => store.sessions.list().length === 2);
        const newest = store.sessions.list().find((s) => s.mode === 'spider');
        expect(newest).toMatchObject({ mode: 'spider', startUrl: `${site.url}/` });
        app.unmount();
        await site.close();
    });

    it('starts from the settings it is given: shown in Options and stored with the session', async () => {
        const settings = { options: { ...DEFAULT_CRAWL_OPTIONS, maxPages: 1234 }, source: 'client.json', fromFile: {}, authOverride: null };
        const prompt = renderApp({ settings });
        await tick();
        prompt.stdin.write('\x0f');
        await until(() => prompt.stdout.lastFrame.includes('Crawl Options'));
        expect(prompt.stdout.lastFrame).toContain('1234');
        prompt.app.unmount();

        const site = await startFixtureSite({ '/': { body: '<title>home</title>' } });
        const crawl = renderApp({ settings, launch: { kind: 'new', url: `${site.url}/` } });
        await until(() => store.sessions.list().length === 1);
        expect(store.sessions.list()[0]!.options.maxPages).toBe(1234);
        crawl.app.unmount();
        await site.close();
    });

    it('crawls a list loaded by the command line', async () => {
        const site = await startFixtureSite({ '/a': { body: '<title>a</title>' } });
        const { app } = renderApp({ list: { urls: [`${site.url}/a`], invalid: 0, duplicates: 0, overLimit: 0, source: 'urls.txt' } });
        await until(() => store.sessions.list().length === 1);
        expect(store.sessions.list()[0]).toMatchObject({ mode: 'list', listSource: 'urls.txt', startUrl: `${site.url}/a` });
        app.unmount();
        await site.close();
    });
});

describe('App saving settings from Options', () => {
    let store: Store;
    let dir: string;
    let personalPath: string;
    let stdout: FakeStdout;
    let stdin: FakeStdin;
    let app: ReturnType<typeof render>;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
        dir = tmpDir();
        personalPath = join(dir, 'personal', 'config.json');
    });
    afterEach(() => {
        app.unmount();
        vi.restoreAllMocks();
        store.close();
    });

    const DOWN = '\u001b[B';
    const RIGHT = '\u001b[C';
    const ESC = '\u001b';
    const CTRL_O = '\x0f';
    const shows = async (text: string) => {
        for (let i = 0; i < 100 && !stdout.lastFrame.includes(text); i++) await tick();
        expect(stdout.lastFrame).toContain(text);
    };
    const press = async (...keys: string[]) => {
        for (const key of keys) {
            stdin.write(key);
            await tick();
        }
    };
    const open = async (launch: React.ComponentProps<typeof App>['launch'] = { kind: 'new' }, key = CTRL_O) => {
        stdout = new FakeStdout();
        stdin = new FakeStdin();
        app = render(React.createElement(App, { store, launch, personalPath }), {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        await tick();
        await press(key);
        await shows('Crawl Options');
    };
    /** Concurrency, Request Delay, then Auto throttle. */
    const toggleAutoThrottle = () => press(DOWN, DOWN, RIGHT);

    it('d saves what differs as the personal defaults; closing alone saves nothing', async () => {
        await open();
        await shows('Settings: built-in defaults');
        expect(stdout.lastFrame).not.toContain('(edited)');
        await toggleAutoThrottle();
        await shows('Settings: built-in defaults (edited)');
        await press(ESC);
        expect(existsSync(personalPath)).toBe(false);
        await press(CTRL_O);
        await shows('Settings: built-in defaults (edited)');
        await press('d');
        await shows('Saved as your defaults');
        await shows('Settings: your defaults');
        expect(stdout.lastFrame).not.toContain('(edited)');
        expect(JSON.parse(readFileSync(personalPath, 'utf8'))).toEqual({ autoThrottle: false });
    });

    it('s saves every setting to a file, asking before it replaces one', async () => {
        const path = join(dir, 'client.json');
        await open();
        await toggleAutoThrottle();
        await press('s', dir, '\r');
        await shows('is a folder');
        await press('s', path, ESC);
        expect(existsSync(path)).toBe(false);
        expect(stdout.lastFrame).toContain('Crawl Options');
        await press('s', path, '\r');
        await shows(`Saved to ${path}`);
        await shows('Settings: client.json');
        const saved = readFileSync(path, 'utf8');
        expect(JSON.parse(saved)).toEqual({ ...DEFAULT_CRAWL_OPTIONS, autoThrottle: false });

        await press(RIGHT, 's', path, '\r');
        await shows('Replace client.json? y/N');
        await press('n');
        expect(readFileSync(path, 'utf8')).toBe(saved);
        await press('s', path, '\r', 'y');
        await shows(`Saved to ${path}`);
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(DEFAULT_CRAWL_OPTIONS);
    });

    it('refuses to save a bad value, and types d and s into a field being edited', async () => {
        await open();
        await press('\r', '\x7f', 'd', 's');
        await shows('ds_');
        await press('\x7f', '\x7f', '0', '\r', 'd');
        await shows('"maxConcurrency" must be between 1 and 50');
        expect(existsSync(personalPath)).toBe(false);
    });

    it('saves a stored session\u2019s settings to a file, never as the defaults', async () => {
        const id = makeSession(store, 'https://e.com/', { maxPages: 77 });
        seedPages(store, id, 1);
        await open({ kind: 'open', id }, 'o');
        await shows(`Settings: session ${id}`);
        await press('d');
        expect(existsSync(personalPath)).toBe(false);
        const path = join(dir, 'from-session.json');
        await press('s', path, '\r');
        await shows(`Saved to ${path}`);
        expect(JSON.parse(readFileSync(path, 'utf8')).maxPages).toBe(77);
        await shows(`Settings: session ${id}`);
        // Back at the prompt the next crawl starts from that session's settings, and says so.
        await press(ESC, 'q', CTRL_O);
        await shows(`Settings: session ${id}`);
    });

    it('adds no rows to Options: a 20-row terminal still shows the last line', async () => {
        await open();
        stdout.rows = 20;
        stdout.emit('resize');
        await tick();
        const rows = () => stdout.lastFrame.split('\n').length;
        const before = rows();
        expect(before).toBeLessThanOrEqual(20);
        await press('s', 'x'.repeat(300));
        await shows('Save to file');
        expect(rows()).toBeLessThanOrEqual(before);
    });
});

describe('App with credentials', () => {
    let store: Store;
    let sites: FixtureSite[];
    let stdout: FakeStdout;
    let stdin: FakeStdin;
    let app: ReturnType<typeof render>;
    beforeEach(() => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
        sites = [];
    });
    afterEach(async () => {
        app.unmount();
        vi.restoreAllMocks();
        store.close();
        await Promise.all(sites.map((s) => s.close()));
    });

    const auth = { headers: { 'X-Secret': 's3' } };
    const options = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, readSitemaps: false, respectRobotsTxt: false };
    const settings = (value: CrawlOptions['auth']) => ({ options: { ...options, auth: value }, source: 'client.json', fromFile: {}, authOverride: null });
    /** Answers 200 only with the secret. */
    const locked = async (delayMs = 0, host?: string) => {
        const site = await startFixtureSite({ '/': (req) => ({ status: req.headers['x-secret'] === 's3' ? 200 : 403, delayMs }) }, host);
        sites.push(site);
        return site;
    };
    const start = (props: Partial<React.ComponentProps<typeof App>>) => {
        stdout = new FakeStdout();
        stdin = new FakeStdin();
        app = render(React.createElement(App, { store, launch: { kind: 'new' }, personalPath: tmpFile('config.json'), ...props }), {
            stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true, exitOnCtrlC: false, patchConsole: false,
        });
    };
    const until = async (cond: () => boolean) => {
        for (let i = 0; i < 100 && !cond(); i++) await tick();
        expect(cond(), stdout.lastFrame).toBe(true);
    };
    const shows = (text: string) => until(() => stdout.lastFrame.includes(text));
    const press = async (...keys: string[]) => {
        for (const key of keys) {
            stdin.write(key);
            await tick();
        }
    };
    /** Back to the prompt, then to another site. Keys typed before the prompt shows would be lost. */
    const leaveFor = async (url: string) => {
        await press('q');
        await shows('SEO Crawler Target');
        await press(url, '\r');
    };
    const finished = (id: number) => until(() => store.sessions.get(id)?.status === 'finished');

    it('checks access, then crawls with the credentials', async () => {
        const site = await locked(300);
        start({ settings: settings(auth), launch: { kind: 'new', url: `${site.url}/` } });
        await shows('Checking access to 127.0.0.1');
        await shows(`Credentials for ${site.url}: X-Secret`);
        expect(store.sessions.list()).toEqual([]);
        await finished(1);
        expect(store.pages.getByUrl(1, `${site.url}/`)?.statusCode).toBe(200);
    });

    it('goes back to the prompt, with the URL, when access is refused', async () => {
        const site = await locked();
        start({ settings: settings({ headers: { 'X-Secret': 'wrong' } }), launch: { kind: 'new', url: `${site.url}/` } });
        await shows('answered 403: check the credentials');
        expect(stdout.lastFrame).toContain(`${site.url}/`);
        expect(store.sessions.list()).toEqual([]);
    });

    it('stops checking on Escape', async () => {
        const site = await locked(2000);
        start({ settings: settings(auth), launch: { kind: 'new', url: `${site.url}/` } });
        await shows('Checking access');
        await press('\u001b');
        await shows('SEO Crawler Target');
        expect(store.sessions.list()).toEqual([]);
    });

    it('keeps a session\u2019s credentials from the next site', async () => {
        const first = await locked();
        const second = await locked(0, '127.0.0.2');
        const { id } = createSession(store, `${first.url}/`, { ...options, auth });
        start({ launch: { kind: 'open', id } });
        await shows('[1] Pages');
        await leaveFor(`${second.url}/`);
        await shows('Credentials for 127.0.0.1 are not used for 127.0.0.2');
        await finished(id + 1);
        expect(second.requests.length).toBeGreaterThan(0);
        for (const r of second.requests) expect(r.headers).not.toHaveProperty('x-secret');
        expect(store.sessions.get(id + 1)!.options.auth).toBeNull();
    });

    it('keeps a list\u2019s credentials from the next site', async () => {
        const first = await locked();
        const second = await locked(0, '127.0.0.2');
        const forFirst = { ...auth, hosts: [first.url] };
        start({ settings: settings(forFirst), launch: { kind: 'new' }, list: { urls: [`${first.url}/`], source: 'urls.txt', invalid: 0, duplicates: 0, overLimit: 0 } });
        await finished(1);
        await shows('a Analyze');
        await leaveFor(`${second.url}/`);
        await shows('Credentials for the last list are not used for 127.0.0.2');
        await finished(2);
        expect(second.requests.length).toBeGreaterThan(0);
        for (const r of second.requests) expect(r.headers).not.toHaveProperty('x-secret');
    });

    it('keeps a stored list\u2019s credentials from its first URL\u2019s site', async () => {
        const first = await locked();
        const second = await locked(0, '127.0.0.2');
        const { id } = createListSession(store, [`${second.url}/`, `${first.url}/`], 'urls.txt', { ...options, auth: { ...auth, hosts: [first.url] } });
        start({ launch: { kind: 'open', id } });
        await shows('[1] Pages');
        await leaveFor(`${second.url}/`);
        await finished(id + 1);
        expect(second.requests.length).toBeGreaterThan(0);
        for (const r of second.requests) expect(r.headers).not.toHaveProperty('x-secret');
    });

    it('resumes with the session\u2019s own credentials, and leaves it alone when they are refused', async () => {
        const site = await locked();
        const good = createSession(store, `${site.url}/`, { ...options, auth });
        const bad = createSession(store, `${site.url}/`, { ...options, auth: { headers: { 'X-Secret': 'wrong' } } });
        for (const s of [good, bad]) {
            const rm = new SqliteRequestManager(store, s.id);
            await rm.addRequest({ url: `${site.url}/`, uniqueKey: `${site.url}/` });
            rm.dispose();
            store.sessions.update(s.id, { status: 'stopped' });
        }
        start({});
        await tick();
        // Newest first: the bad one, then the good one.
        await press('\x13', 'r', '\u001b');
        await shows('answered 403');
        expect(store.sessions.get(bad.id)!.status).toBe('stopped');
        await press('\u001b[B', 'r', '\u001b');
        await finished(good.id);
        expect(store.pages.getByUrl(good.id, `${site.url}/`)?.statusCode).toBe(200);
    });

    it('shows them in Options without a field, and leaves them out of the defaults', async () => {
        const personalPath = tmpFile('config.json');
        start({ settings: settings({ ...auth, basicAuth: { username: 'u', password: 'p' } }), personalPath });
        stdout.columns = 80;
        stdout.rows = 20;
        stdout.emit('resize');
        await press('\x0f', '\t', '\t');
        await shows('Credentials: 1 header, basic auth');
        expect(stdout.lastFrame.split('\n').length).toBeLessThanOrEqual(20);
        await press('\u001b[A', 'd');
        await shows('Saved as your defaults');
        expect(readFileSync(personalPath, 'utf8')).not.toContain('auth"');
        const path = tmpFile('client.json');
        await press('s', path, '\r');
        await shows('Saved to');
        expect(JSON.parse(readFileSync(path, 'utf8')).auth.headers).toEqual(auth.headers);
    });
});

describe('App when rendering needs the browser', () => {
    let store: Store;
    let site: FixtureSite;
    let stdout: FakeStdout;
    let stdin: FakeStdin;
    let app: ReturnType<typeof render>;
    beforeEach(async () => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
        site = await startFixtureSite({ '/': { body: '<title>t</title>' } });
    });
    afterEach(async () => {
        app.unmount();
        vi.restoreAllMocks();
        store.close();
        await site.close();
    });

    const options = { ...DEFAULT_CRAWL_OPTIONS, requestDelayMs: 0, readSitemaps: false, respectRobotsTxt: false, renderJs: true };
    type Browser = NonNullable<React.ComponentProps<typeof App>['browser']>;
    type State = Awaited<ReturnType<Browser['probe']>>;
    /** Probes answer with each of `states`, then with the last again. */
    const fakeBrowser = (...states: State[]) => ({
        probe: vi.fn<Browser['probe']>(() => Promise.resolve(states.length > 1 ? states.shift()! : states[0]!)),
        install: vi.fn<Browser['install']>(() => Promise.resolve()),
    });
    const MISSING: State = { kind: 'missing' };
    const READY: State = { kind: 'ready' };
    const start = (browser: Browser, props: Partial<React.ComponentProps<typeof App>> = {}) => {
        stdout = new FakeStdout();
        stdin = new FakeStdin();
        app = render(React.createElement(App, {
            store, launch: { kind: 'new', url: `${site.url}/` }, personalPath: tmpFile('config.json'), browser,
            settings: { options, source: 'client.json', fromFile: {}, authOverride: null }, ...props,
        }), {
            stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true, exitOnCtrlC: false, patchConsole: false,
        });
    };
    const until = async (cond: () => boolean) => {
        for (let i = 0; i < 100 && !cond(); i++) await tick();
        expect(cond(), stdout.lastFrame).toBe(true);
    };
    const shows = (text: string) => until(() => stdout.lastFrame.includes(text));
    const press = async (...keys: string[]) => {
        for (const key of keys) {
            await tick();
            stdin.write(key);
            await tick();
        }
    };

    it('asks before a crawl from the command line, creating nothing until it is answered', async () => {
        start(fakeBrowser(MISSING));
        await shows('Download it now?');
        expect(store.sessions.list()).toEqual([]);
        expect(site.requests).toEqual([]);
        await press('\u001b');
        await shows('SEO Crawler Target');
        expect(stdout.lastFrame).toContain(`${site.url}/`);
        expect(store.sessions.list()).toEqual([]);
    });

    it('crawls without rendering on No, this time only', async () => {
        const browser = fakeBrowser(MISSING);
        start(browser);
        await shows('Download it now?');
        await press('n');
        await until(() => store.sessions.get(1)?.status === 'finished');
        expect(store.sessions.get(1)!.options.renderJs).toBe(false);
        expect(store.pages.count(1)).toBe(1);
        await press('q');
        await shows('SEO Crawler Target');
        await press(`${site.url}/`, '\r');
        await shows('Download it now?');
        expect(browser.install).not.toHaveBeenCalled();
    });

    it('downloads on Yes, then crawls with rendering', async () => {
        const browser = fakeBrowser(MISSING, READY);
        start(browser);
        await shows('Download it now?');
        await press('y');
        await until(() => store.sessions.list().length === 1);
        expect(browser.install).toHaveBeenCalledOnce();
        expect(store.sessions.get(1)!.options.renderJs).toBe(true);
    });

    it('says what is wrong, offering no download, when the browser is there but cannot start', async () => {
        start(fakeBrowser({ kind: 'broken', message: 'The browser needs system libraries' }));
        await shows('The browser needs system libraries');
        expect(stdout.lastFrame).toContain('SEO Crawler Target');
        expect(stdout.lastFrame).not.toContain('Download it now?');
        expect(store.sessions.list()).toEqual([]);
    });

    it('never looks for a browser when rendering is off', async () => {
        const browser = fakeBrowser(MISSING);
        start(browser, { settings: { options: { ...options, renderJs: false }, source: 'client.json', fromFile: {}, authOverride: null } });
        await until(() => store.sessions.get(1)?.status === 'finished');
        expect(browser.probe).not.toHaveBeenCalled();
    });

    it('leaves a rendered session alone when a restart goes back, and unlocks it', async () => {
        const { id } = createSession(store, `${site.url}/`, options);
        seedPages(store, id, 2);
        store.sessions.update(id, { status: 'stopped' });
        store.sessions.acquireLock(id);
        start(fakeBrowser(MISSING), { launch: { kind: 'restart', id } });
        await shows('Max Pages');
        await press('\u001b');
        await shows('[Y] Yes   [Esc] Back');
        await press('\u001b');
        await shows('[1] Pages');
        expect(store.pages.count(id)).toBe(2);
        expect(store.sessions.get(id)!.ownerPid).toBeNull();
        expect(site.requests).toEqual([]);
    });
});

describe('App Structure view', () => {
    let store: Store;
    let id: number;
    let stdout: FakeStdout;
    let stdin: FakeStdin;
    let app: ReturnType<typeof render>;
    const put = (...paths: string[]) => {
        for (const path of paths) store.pages.upsert(id, makeNewPage(`https://e.com${path}`, { title: `T${path}` }));
    };
    beforeEach(async () => {
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        store = Store.open(':memory:');
        id = makeSession(store);
        put('/', '/about', '/blog/1', '/blog/2', '/blog/old/3', '/shop/1');
        stdout = new FakeStdout();
        stdin = new FakeStdin();
        app = render(React.createElement(App, { store, launch: { kind: 'open', id } }), {
            stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false,
        });
        await tick();
        await press('6');
    });
    afterEach(() => {
        app.unmount();
        vi.restoreAllMocks();
        store.close();
    });
    const [UP, DOWN, RIGHT, LEFT] = ['\u001b[A', '\u001b[B', '\u001b[C', '\u001b[D'];
    const press = async (...keys: string[]) => {
        for (const key of keys) {
            stdin.write(key);
            await tick();
        }
    };
    const screen = () => stdout.lastFrame;

    it('opens on the site\u2019s folders, and opens and closes them', async () => {
        expect(screen()).toContain('▾ https://e.com/');
        expect(screen()).toMatch(/▸ blog\/ .* 3 /);
        await press(DOWN, RIGHT);
        expect(screen()).toContain('▾ blog/');
        expect(screen()).toContain('▸ old/');
        // Right on an open folder goes in; left goes up, then closes.
        await press(RIGHT, RIGHT);
        expect(screen()).toContain('▾ old/');
        await press(LEFT, LEFT);
        expect(screen()).toContain('▸ old/');
        expect(screen()).toContain('https://e.com/blog/');
        await press(LEFT);
        expect(screen()).not.toContain('old/');
        await press(' ');
        expect(screen()).toContain('old/');
    });

    it('shows a folder\u2019s pages on Enter, and comes back to the same place', async () => {
        await press(DOWN, RIGHT, '\r');
        expect(screen()).toContain('filter: In /blog/');
        expect(screen()).toContain('3 of 6 match');
        await press('x', '6');
        expect(screen()).not.toContain('filter:');
        expect(screen()).toContain('▾ blog/');
        await press(UP, '\r');
        expect(screen()).toContain('6 of 6 match');
    });

    it('reads nothing again when it comes back to the same data', async () => {
        await press(DOWN, RIGHT);
        const read = vi.spyOn(store.structure, 'children');
        await press('1', '6');
        expect(screen()).toContain('▾ blog/');
        expect(read).not.toHaveBeenCalled();
    });

    it('opens a page\u2019s detail on Enter', async () => {
        await press('\u001b[F', '\r');
        expect(screen()).toContain('T/about');
    });

    it('keeps open folders and the selection when the counts change', async () => {
        await press(DOWN, DOWN);
        expect(screen()).toContain('https://e.com/shop/');
        await press(RIGHT);
        // Now shop has more pages than blog, so it moves up.
        put('/shop/2', '/shop/3', '/shop/4', '/shop/5');
        await press('a');
        for (let i = 0; i < 40 && !screen().includes('Analysis complete'); i++) await tick();
        expect(screen()).toMatch(/▾ shop\/ .* 5 /);
        expect(screen().indexOf('shop/')).toBeLessThan(screen().indexOf('blog/'));
        await press('\r');
        expect(screen()).toContain('filter: In /shop/');
    });
});
