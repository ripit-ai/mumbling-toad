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
