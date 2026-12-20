import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { installBrowser } from '../browser/install.js';
import { BrowserPrompt } from './browser-prompt.js';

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

describe('BrowserPrompt', () => {
    let app: ReturnType<typeof render>;
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
        app.unmount();
        vi.restoreAllMocks();
    });

    type Install = typeof installBrowser;
    /** An install the test steers: it ends when told to, or on cancel. */
    const steered = () => {
        const runs: { progress: (percent: number) => void; done: () => void; fail: (message: string) => void; signal: AbortSignal }[] = [];
        const install: Install = (opts = {}) => new Promise((resolve, reject) => {
            opts.signal!.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
            runs.push({
                progress: (percent) => opts.onProgress!({ percent, total: '114.3 MiB' }), done: resolve,
                fail: (message) => reject(new Error(message)), signal: opts.signal!,
            });
        });
        return { runs, install };
    };
    const mount = (canSkip = true) => {
        const stdin = new FakeStdin();
        const stdout = new FakeStdout();
        const { runs, install } = steered();
        const on = { onInstalled: vi.fn(), onSkip: vi.fn(), onBack: vi.fn() };
        app = render(React.createElement(BrowserPrompt, { canSkip, install, ...on }), {
            stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true, exitOnCtrlC: false, patchConsole: false,
        });
        const press = async (key: string) => {
            await new Promise((r) => setTimeout(r, 30));
            stdin.write(key);
        };
        const shows = (text: string) => vi.waitFor(() => expect(stdout.lastFrame).toContain(text));
        return { press, shows, runs, stdout, ...on };
    };

    it('asks, and passes on No and Back', async () => {
        const { press, shows, onSkip, onBack, runs } = mount();
        await shows('JavaScript rendering needs a browser (about 120 MB, downloaded once).');
        await shows('[Y] Yes   [N] No, crawl without rendering   [Esc] Back');
        await press('n');
        await vi.waitFor(() => expect(onSkip).toHaveBeenCalledOnce());
        await press('\u001b');
        await vi.waitFor(() => expect(onBack).toHaveBeenCalledOnce());
        expect(runs).toEqual([]);
    });

    it('offers no way on without the browser when the session was rendered', async () => {
        const { press, shows, onSkip, stdout } = mount(false);
        await shows('[Y] Yes   [Esc] Back');
        expect(stdout.lastFrame).not.toContain('[N]');
        await press('n');
        await press('n');
        expect(onSkip).not.toHaveBeenCalled();
    });

    it('downloads on Yes, showing progress, and goes on once', async () => {
        const { press, shows, runs, onInstalled } = mount();
        await press('Y');
        await shows('Downloading the browser…');
        runs[0]!.progress(40);
        await shows('Downloading the browser… 40% of 114.3 MiB');
        await press('y');
        await press('n');
        expect(runs).toHaveLength(1);
        runs[0]!.done();
        await vi.waitFor(() => expect(onInstalled).toHaveBeenCalledOnce());
    });

    it('cancels the download on Esc and asks again', async () => {
        const { press, shows, runs, onBack } = mount();
        await press('y');
        await shows('[Esc] Cancel');
        await press('\u001b');
        await shows('Download it now?');
        expect(runs[0]!.signal.aborted).toBe(true);
        expect(onBack).not.toHaveBeenCalled();
    });

    it('says why a download failed, and tries again', async () => {
        const { press, shows, runs } = mount();
        await press('y');
        await vi.waitFor(() => expect(runs).toHaveLength(1));
        runs[0]!.fail('getaddrinfo ENOTFOUND cdn.playwright.dev');
        await shows('The download failed: getaddrinfo ENOTFOUND cdn.playwright.dev');
        await shows('[Y] Try again   [N] No, crawl without rendering   [Esc] Back');
        await press('y');
        await vi.waitFor(() => expect(runs).toHaveLength(2));
    });

    it('cancels the download when it goes away', async () => {
        const { press, runs } = mount();
        await press('y');
        await vi.waitFor(() => expect(runs).toHaveLength(1));
        app.unmount();
        await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true));
    });
});
