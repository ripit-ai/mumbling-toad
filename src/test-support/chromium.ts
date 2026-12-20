import { readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { Renderer } from '../crawler/renderer.js';

/**
 * For browser tests' `beforeAll`: fail (never skip) when Chromium is not installed. Launches the browser
 * the renderer launches (headless, which is Playwright's chromium_headless_shell, not the full chrome
 * binary), so a missing executable fails with the renderer's CHROMIUM_MISSING_MESSAGE.
 */
export async function requireChromium(): Promise<void> {
    const renderer = await Renderer.launch({
        userAgent: 'requireChromium',
        viewport: { preset: 'custom', width: 800, height: 600 },
        blockAssets: false,
        renderWaitMs: 0,
        screenshots: 'off',
    });
    await renderer.close();
}

/** Playwright's browser folder, and the headless shell in it (Playwright only names the full browser's path). */
export function installedBrowser(): { folder: string; executable: string } {
    let full = chromium.executablePath();
    while (!/^chromium-\d+$/.test(basename(full))) {
        if (dirname(full) === full) throw new Error(`No browser folder in ${chromium.executablePath()}`);
        full = dirname(full);
    }
    const folder = dirname(full);
    const shell = join(folder, basename(full).replace('chromium-', 'chromium_headless_shell-'));
    const name = readdirSync(shell, { recursive: true, encoding: 'utf8' }).find((f) => /^(chrome-)?headless[-_]shell(\.exe)?$/.test(basename(f)));
    if (!name) throw new Error(`No headless shell in ${shell}`);
    return { folder, executable: join(shell, name) };
}
