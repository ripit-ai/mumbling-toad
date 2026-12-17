import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.js';
import { Store } from './storage/store.js';
import { tmpDir } from './storage/test-helpers.js';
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

const tick = () => new Promise((resolve) => setTimeout(resolve, 50));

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
            await press('\u001b[B');
            await press('\u001b[B'); // ↓↓ to Broken links CSV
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
});
