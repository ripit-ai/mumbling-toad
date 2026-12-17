import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { CHROMIUM_MISSING_MESSAGE } from '../crawler/renderer.js';

/** For browser tests' `beforeAll`: fail (never skip) when Chromium is not installed. */
export async function requireChromium(): Promise<void> {
    if (!existsSync(chromium.executablePath())) throw new Error(CHROMIUM_MISSING_MESSAGE);
}
