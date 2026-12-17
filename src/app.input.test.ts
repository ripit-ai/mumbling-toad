import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.js';
import { Store } from './storage/store.js';
import { makeSession, seedPages } from './test-support/pages.js';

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
