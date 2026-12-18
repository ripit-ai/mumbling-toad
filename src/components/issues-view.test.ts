import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import type { IssueRow } from './issues-view-model.js';
import { IssuesView } from './issues-view.js';

class FakeStdout extends EventEmitter {
    columns = 120;
    rows = 30;
    isTTY = true;
    write = (): boolean => true;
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

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
const row = (id: string, count: number): IssueRow => ({ def: ISSUE_BY_ID.get(id)!, count });
const DOWN = '\u001b[B';

describe('IssuesView selection', () => {
    beforeEach(() => {
        // The repo compiles JSX with the classic transform (tsconfig `jsx: react`); React 19 says so once.
        const warn = console.warn;
        vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
            if (!String(args[0]).includes('outdated JSX transform')) warn(...args);
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const mount = (rows: IssueRow[]) => {
        const stdin = new FakeStdin();
        const onDrill = vi.fn<(id: string) => void>();
        const element = (r: IssueRow[]) => React.createElement(IssuesView, { rows: r, isFocused: true, width: 110, height: 20, onDrill });
        const app = render(element(rows), {
            stdout: new FakeStdout() as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            exitOnCtrlC: false,
            patchConsole: false,
        });
        const press = async (key: string) => {
            stdin.write(key);
            await tick();
        };
        const update = async (r: IssueRow[]) => {
            app.rerender(element(r));
            await tick();
        };
        return { app, onDrill, press, update };
    };

    it('stays on the same issue when counts re-sort the rows', async () => {
        const { app, onDrill, press, update } = mount([row('title-missing', 9), row('h1-missing', 5), row('response-4xx', 1)]);
        try {
            await tick();
            await press(DOWN);
            // The crawl wrote more pages: h1-missing now has the most and sorts first.
            await update([row('h1-missing', 20), row('title-missing', 9), row('response-4xx', 1)]);
            await press('\r');
            expect(onDrill).toHaveBeenLastCalledWith('h1-missing');
            // Down moves from the issue's new place.
            await press(DOWN);
            await press('\r');
            expect(onDrill).toHaveBeenLastCalledWith('title-missing');
        } finally {
            app.unmount();
        }
    });

    it('falls back to the same place, clamped to the list, when the selected issue is gone', async () => {
        const { app, onDrill, press, update } = mount([row('title-missing', 9), row('h1-missing', 5), row('response-4xx', 1)]);
        try {
            await tick();
            await press(DOWN);
            await press(DOWN);
            await update([row('title-missing', 9), row('h1-missing', 5)]);
            await press('\r');
            expect(onDrill).toHaveBeenLastCalledWith('h1-missing');
        } finally {
            app.unmount();
        }
    });
});
