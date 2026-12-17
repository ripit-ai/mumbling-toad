import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import type { ScreenshotMode, Viewport } from './types.js';
import { isMobileViewport } from './viewports.js';

export const CHROMIUM_MISSING_MESSAGE = 'Chromium is not installed: run "pnpm exec playwright install chromium"';

/** Chromium cannot capture a taller image: full-page screenshots are clipped to it. */
export const MAX_SCREENSHOT_HEIGHT = 16384;

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const SCREENSHOT_TIMEOUT_MS = 30_000;
const DISCONNECT_GRACE_MS = 2_000;
const TARGET_CLOSED = /target page, context or browser has been closed|browser has been closed/i;
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
const DROPPED_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie']);

export interface RendererOptions {
    userAgent: string;
    viewport: Viewport;
    blockAssets: boolean;
    renderWaitMs: number;
    screenshots: ScreenshotMode;
    /** Cap on the page load (to `load`). Default 30 000 ms. */
    navigationTimeoutMs?: number;
    /** Test seam: the Chromium binary to launch. */
    executablePath?: string;
}

export interface RenderInput {
    url: string;
    status: number;
    headers: Record<string, string>;
    /** The decoded HTML. */
    body: string;
}

export interface RenderResult {
    html: string;
    clientRedirect: string | null;
    screenshot: Buffer | null;
    screenshotError: string | null;
}

/**
 * `page`: this page failed (timeout, navigation error). `crash`: the browser died under it.
 * `closed`: the renderer was being closed.
 */
export class RenderError extends Error {
    constructor(
        readonly kind: 'page' | 'crash' | 'closed',
        message: string,
    ) {
        super(message);
        this.name = 'RenderError';
    }
}

export type RendererLike = Pick<Renderer, 'render' | 'close' | 'crashes'>;

interface Running {
    browser: Browser;
    context: BrowserContext;
    /** Settles when the browser disconnects, whatever the cause. */
    gone: Promise<void>;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const withoutFragment = (url: string) => url.split('#', 1)[0];

/** One headless Chromium, one context, one page per render. Relaunches once after a crash. */
export class Renderer {
    private running: Running | null = null;
    private relaunching: Promise<Running> | null = null;
    private closing = false;
    private crashCount = 0;

    private constructor(private readonly opts: RendererOptions) {}

    static async launch(opts: RendererOptions): Promise<Renderer> {
        const renderer = new Renderer(opts);
        renderer.adopt(await start(opts));
        return renderer;
    }

    /** Browser crashes (disconnects not caused by `close()`) so far. */
    get crashes(): number {
        return this.crashCount;
    }

    async render(input: RenderInput): Promise<RenderResult> {
        const running = await this.ensureRunning();
        let page: Page | null = null;
        try {
            page = await running.context.newPage();
            return await this.renderIn(page, input);
        } catch (err) {
            throw await this.classify(err, running);
        } finally {
            await page?.close().catch(() => {});
        }
    }

    async close(): Promise<void> {
        if (this.closing) return;
        this.closing = true;
        const running = this.running ?? (await this.relaunching?.catch(() => null));
        this.running = null;
        await running?.browser.close().catch(() => {});
    }

    private async ensureRunning(): Promise<Running> {
        if (this.closing) throw new RenderError('closed', 'renderer closed');
        if (this.running) return this.running;
        if (this.crashCount >= 2) throw new RenderError('crash', 'browser crashed twice');
        // Renders that find the browser gone share one relaunch.
        this.relaunching ??= start(this.opts)
            .then((running) => {
                this.adopt(running);
                return running;
            })
            .finally(() => {
                this.relaunching = null;
            });
        let running: Running;
        try {
            running = await this.relaunching;
        } catch (err) {
            throw new RenderError('crash', `browser relaunch failed: ${message(err)}`);
        }
        if (this.closing) throw new RenderError('closed', 'renderer closed');
        return running;
    }

    private adopt(running: Running): void {
        this.running = running;
        void running.gone.then(() => {
            if (this.closing) return;
            this.crashCount++;
            if (this.running === running) this.running = null;
        });
    }

    private async classify(err: unknown, running: Running): Promise<RenderError> {
        if (err instanceof RenderError) return err;
        // Playwright can reject in-flight calls before it reports the browser disconnected: wait briefly for that.
        if (running.browser.isConnected() && TARGET_CLOSED.test(message(err))) {
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([running.gone, new Promise((resolve) => (timer = setTimeout(resolve, DISCONNECT_GRACE_MS)))]);
            clearTimeout(timer);
        }
        if (this.closing) return new RenderError('closed', 'renderer closed');
        if (!running.browser.isConnected()) return new RenderError('crash', `browser crashed: ${message(err)}`);
        return new RenderError('page', message(err));
    }

    private async renderIn(page: Page, input: RenderInput): Promise<RenderResult> {
        let documentServed = false;
        let clientRedirect: string | null = null;

        await page.route('**/*', async (route: Route) => {
            const request = route.request();
            if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
                if (!documentServed) {
                    documentServed = true;
                    await route.fulfill({ status: input.status, headers: documentHeaders(input.headers), body: input.body });
                    return;
                }
                if (clientRedirect === null && withoutFragment(request.url()) !== withoutFragment(input.url)) {
                    clientRedirect = request.url();
                }
                await route.abort();
                return;
            }
            if (this.opts.blockAssets && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) {
                await route.abort();
                return;
            }
            await route.continue();
        });

        await page.goto(input.url, {
            waitUntil: 'load',
            timeout: this.opts.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
        });
        await waitForNetworkIdle(page, this.opts.renderWaitMs);

        let screenshot: Buffer | null = null;
        let screenshotError: string | null = null;
        if (this.opts.screenshots !== 'off') {
            try {
                screenshot = await this.screenshot(page);
            } catch (err) {
                screenshotError = message(err);
            }
        }

        return { html: await page.content(), clientRedirect, screenshot, screenshotError };
    }

    private async screenshot(page: Page): Promise<Buffer> {
        if (this.opts.screenshots === 'viewport') return page.screenshot({ timeout: SCREENSHOT_TIMEOUT_MS });
        const { width, height } = await page.evaluate(() => {
            const root = document.documentElement;
            return {
                width: Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0),
                height: Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0),
            };
        });
        if (height <= MAX_SCREENSHOT_HEIGHT) return page.screenshot({ fullPage: true, timeout: SCREENSHOT_TIMEOUT_MS });
        return page.screenshot({
            fullPage: true,
            clip: { x: 0, y: 0, width, height: MAX_SCREENSHOT_HEIGHT },
            timeout: SCREENSHOT_TIMEOUT_MS,
        });
    }
}

async function start(opts: RendererOptions): Promise<Running> {
    let browser: Browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: opts.executablePath });
    } catch (err) {
        if (/executable doesn't exist/i.test(message(err))) throw new Error(CHROMIUM_MISSING_MESSAGE, { cause: err });
        throw err;
    }
    const gone = new Promise<void>((resolve) => browser.once('disconnected', () => resolve()));
    try {
        const mobile = isMobileViewport(opts.viewport);
        const context = await browser.newContext({
            userAgent: opts.userAgent,
            viewport: { width: opts.viewport.width, height: opts.viewport.height },
            deviceScaleFactor: 1,
            isMobile: mobile,
            hasTouch: mobile,
            ignoreHTTPSErrors: true,
            // A fulfilled document has no address space, so Chromium would treat it as public and block
            // its requests to loopback and private hosts. Assets load from any host (no private-network guards).
            permissions: ['local-network-access'],
        });
        return { browser, context, gone };
    } catch (err) {
        await browser.close().catch(() => {});
        throw err;
    }
}

function documentHeaders(headers: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        const lower = name.toLowerCase();
        if (!DROPPED_HEADERS.has(lower) && lower !== 'content-type') out[lower] = value;
    }
    out['content-type'] = 'text/html; charset=utf-8';
    return out;
}

/** Waits for no requests for 500 ms (Playwright's `networkidle`), at most `ms`. */
async function waitForNetworkIdle(page: Page, ms: number): Promise<void> {
    if (ms <= 0) return;
    const idle = page.waitForLoadState('networkidle', { timeout: 0 });
    idle.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    try {
        await Promise.race([idle, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
    } finally {
        clearTimeout(timer);
    }
}
