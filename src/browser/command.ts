/** `--install-browser`, and the check a headless crawl makes before it starts. */
import { CHROMIUM_MISSING_MESSAGE } from '../crawler/renderer.js';
import { installBrowser, probeBrowser } from './install.js';

/** Download the browser if it isn't there; resolves with the exit code. */
export async function installFromCommandLine(out: (line: string) => void, err: (line: string) => void): Promise<number> {
    const before = await probeBrowser();
    if (before.kind === 'ready') {
        out('The browser is already installed.');
        return 0;
    }
    if (before.kind === 'broken') {
        err(before.message);
        return 1;
    }
    const stop = new AbortController();
    const onSignal = () => stop.abort();
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    let shown = -1;
    try {
        out('Downloading the browser...');
        await installBrowser({
            signal: stop.signal,
            onProgress: ({ percent, total }) => {
                const step = Math.floor(percent / 10);
                if (step > shown) out(`${percent}% of ${total}`);
                shown = Math.max(shown, step);
            },
        });
    } catch (e) {
        if (stop.signal.aborted) {
            err('Cancelled: the browser is not installed.');
            return 130;
        }
        err(`Could not download the browser: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
    } finally {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
    }
    const after = await probeBrowser();
    if (after.kind !== 'ready') {
        err(after.kind === 'broken' ? `Downloaded, but the browser can't start. ${after.message}` : CHROMIUM_MISSING_MESSAGE);
        return 1;
    }
    out('The browser is installed.');
    return 0;
}

/** Throws, saying what to do, when the browser can't render. */
export async function requireBrowser(): Promise<void> {
    const state = await probeBrowser();
    if (state.kind === 'missing') throw new Error(CHROMIUM_MISSING_MESSAGE);
    if (state.kind === 'broken') throw new Error(state.message);
}
