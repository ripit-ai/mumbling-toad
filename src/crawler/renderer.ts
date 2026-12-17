import {
    chromium,
    type Browser,
    type BrowserContext,
    type BrowserContextOptions,
    type Frame,
    type Page,
    type Request,
    type Route,
} from 'playwright';
import type { ScreenshotMode, Viewport } from './types.js';
import { isMobileViewport } from './viewports.js';

export const CHROMIUM_MISSING_MESSAGE = 'Chromium is not installed: run "pnpm exec playwright install chromium"';

export const CHROMIUM_SANDBOX_MESSAGE =
    'Chromium could not start its sandbox: enable it on this system (e.g. allow unprivileged user namespaces), or set MUMBLING_TOAD_NO_SANDBOX=1 to run Chromium without it';

/** Chromium cannot capture a taller image: full-page screenshots are clipped to it. */
export const MAX_SCREENSHOT_HEIGHT = 16384;

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const DEFAULT_POST_LOAD_GRACE_MS = 30_000;
const SCREENSHOT_TIMEOUT_MS = 30_000;
const CONTEXT_CLOSE_TIMEOUT_MS = 5_000;
const DISCONNECT_GRACE_MS = 2_000;
/** After a later main-frame navigation is intercepted, how long `load` may still take before the DOM is read as it stands. */
const REDIRECT_LOAD_GRACE_MS = 1_000;
const TARGET_CLOSED = /target page, context or browser has been closed|browser has been closed/i;
const MISSING_EXECUTABLE = /executable doesn't exist/i;
const SANDBOX_FAILED = /sandboxing failed|no usable sandbox/i;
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
    /** After `load`, the wait, screenshot and content must finish within `renderWaitMs` plus this. Default 30 000 ms. */
    postLoadGraceMs?: number;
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
    /** Settles when the browser disconnects, whatever the cause. */
    gone: Promise<void>;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const withoutFragment = (url: string) => url.split('#', 1)[0];

/**
 * One headless Chromium per crawl; a fresh context (no cookies, storage or service workers carried over)
 * and one page per render. Relaunches once after a crash.
 */
export class Renderer {
    private running: Running | null = null;
    private relaunching: Promise<Running> | null = null;
    private closing = false;
    private crashCount = 0;
    private readonly contextOptions: BrowserContextOptions;

    private constructor(private readonly opts: RendererOptions) {
        const mobile = isMobileViewport(opts.viewport);
        this.contextOptions = {
            userAgent: opts.userAgent,
            viewport: { width: opts.viewport.width, height: opts.viewport.height },
            deviceScaleFactor: 1,
            isMobile: mobile,
            hasTouch: mobile,
            ignoreHTTPSErrors: true,
            // A fulfilled document has no address space, so Chromium would treat it as public and block
            // its requests to loopback and private hosts. Assets load from any host (no private-network guards).
            permissions: ['local-network-access'],
            serviceWorkers: 'block',
        };
    }

    static async launch(opts: RendererOptions): Promise<Renderer> {
        const renderer = new Renderer(opts);
        renderer.adopt(await start(opts));
        return renderer;
    }

    /** Browser crashes so far: disconnects not caused by `close()`, and a failed relaunch. */
    get crashes(): number {
        return this.crashCount;
    }

    async render(input: RenderInput): Promise<RenderResult> {
        const running = await this.ensureRunning();
        let context: BrowserContext | null = null;
        try {
            context = await running.browser.newContext(this.contextOptions);
            return await this.renderIn(context, input);
        } catch (err) {
            throw await this.classify(err, running);
        } finally {
            if (context) await closeWithin(context, CONTEXT_CLOSE_TIMEOUT_MS);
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
        // Renders that find the browser gone share one relaunch attempt. A failed relaunch is the second crash.
        this.relaunching ??= start(this.opts)
            .then(
                (running) => {
                    this.adopt(running);
                    return running;
                },
                (err: unknown) => {
                    if (!this.closing) this.crashCount++;
                    throw err;
                },
            )
            .finally(() => {
                this.relaunching = null;
            });
        let running: Running;
        try {
            running = await this.relaunching;
        } catch (err) {
            if (this.closing) throw new RenderError('closed', 'renderer closed');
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
            const timer = delay(DISCONNECT_GRACE_MS);
            await Promise.race([running.gone, timer]);
            timer.cancel();
        }
        if (this.closing) return new RenderError('closed', 'renderer closed');
        if (!running.browser.isConnected()) return new RenderError('crash', `browser crashed: ${message(err)}`);
        return new RenderError('page', message(err));
    }

    private async renderIn(context: BrowserContext, input: RenderInput): Promise<RenderResult> {
        let documentServed = false;
        let clientRedirect: string | null = null;
        let page: Page | null = null;
        // Settles on the first later main-frame navigation the page attempts (a reload included).
        let onNavigation: () => void = () => {};
        const navigated = new Promise<void>((resolve) => (onNavigation = resolve));

        // On the context, not the page, so pop-ups' requests pass through it too.
        await context.route('**/*', async (route: Route) => {
            const request = route.request();
            // A pop-up's first navigation comes before its frame exists: `frame` is null then.
            const frame = request.isNavigationRequest() ? frameOf(request) : undefined;
            if (frame === null || frame?.parentFrame() === null) {
                if (!page || frame !== page.mainFrame()) {
                    await route.abort();
                    return;
                }
                if (!documentServed) {
                    documentServed = true;
                    await route.fulfill({ status: input.status, headers: documentHeaders(input.headers), body: input.body });
                    return;
                }
                if (clientRedirect === null && withoutFragment(request.url()) !== withoutFragment(input.url)) {
                    clientRedirect = request.url();
                }
                onNavigation();
                // 204 No Content: the browser cancels the navigation and keeps the current document. An
                // aborted navigation would commit Chromium's error page in its place.
                await route.fulfill({ status: 204 });
                return;
            }
            if (this.opts.blockAssets && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) {
                await route.abort();
                return;
            }
            await route.continue();
        });

        page = await context.newPage();
        const loaded = page;
        // Registered after our page exists: any later page in the context is a pop-up. Close it (the route
        // above has already aborted its navigation).
        context.on('page', (other) => {
            if (other !== loaded) void other.close().catch(() => {});
        });
        await this.load(loaded, input.url, navigated);

        // A script that loops after load would hang content() and the screenshot: bound the whole phase.
        const deadlineMs = Math.max(0, this.opts.renderWaitMs) + (this.opts.postLoadGraceMs ?? DEFAULT_POST_LOAD_GRACE_MS);
        const { html, screenshot, screenshotError } = await withDeadline(
            this.afterLoad(loaded),
            deadlineMs,
            () => new RenderError('page', `render did not finish within ${deadlineMs} ms after load`),
        );
        return { html, clientRedirect, screenshot, screenshotError };
    }

    /**
     * Navigate to the document and wait for `load`. A navigation the page starts while still loading stops
     * its load, so once one is intercepted, `load` gets a short grace and the DOM is then read as it stands.
     */
    private async load(page: Page, url: string, navigated: Promise<void>): Promise<void> {
        const timeout = this.opts.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
        const started = Date.now();
        await page.goto(url, { waitUntil: 'commit', timeout });
        const loaded = page.waitForLoadState('load', { timeout: Math.max(1, timeout - (Date.now() - started)) });
        loaded.catch(() => {});
        let grace: ReturnType<typeof delay> | undefined;
        try {
            await Promise.race([
                loaded,
                navigated.then(async () => {
                    grace = delay(REDIRECT_LOAD_GRACE_MS);
                    await Promise.race([loaded.catch(() => {}), grace]);
                }),
            ]);
        } finally {
            grace?.cancel();
        }
    }

    private async afterLoad(page: Page): Promise<Omit<RenderResult, 'clientRedirect'>> {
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

        return { html: await page.content(), screenshot, screenshotError };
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
    try {
        const browser = await chromium.launch({
            headless: true,
            executablePath: opts.executablePath,
            chromiumSandbox: process.env['MUMBLING_TOAD_NO_SANDBOX'] !== '1',
        });
        const gone = new Promise<void>((resolve) => browser.once('disconnected', () => resolve()));
        return { browser, gone };
    } catch (err) {
        if (MISSING_EXECUTABLE.test(message(err))) throw new Error(CHROMIUM_MISSING_MESSAGE, { cause: err });
        if (SANDBOX_FAILED.test(message(err))) throw new Error(CHROMIUM_SANDBOX_MESSAGE, { cause: err });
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

function frameOf(request: Request): Frame | null {
    try {
        return request.frame();
    } catch {
        return null;
    }
}

function delay(ms: number): Promise<void> & { cancel(): void } {
    let timer: NodeJS.Timeout | undefined;
    const p = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
    return Object.assign(p, { cancel: () => clearTimeout(timer) });
}

/** Resolves or rejects with `work`, or rejects with `onExpiry()` after `ms`; `work`'s later rejection is swallowed. */
async function withDeadline<T>(work: Promise<T>, ms: number, onExpiry: () => Error): Promise<T> {
    work.catch(() => {});
    const timer = delay(ms);
    try {
        return await Promise.race([
            work,
            timer.then(() => {
                throw onExpiry();
            }),
        ]);
    } finally {
        timer.cancel();
    }
}

/** Closes the context, giving up after `ms`: a hung renderer must not hang the crawl. */
async function closeWithin(context: BrowserContext, ms: number): Promise<void> {
    const timer = delay(ms);
    await Promise.race([context.close().catch(() => {}), timer]);
    timer.cancel();
}

/** Waits for no requests for 500 ms (Playwright's `networkidle`), at most `ms`. */
async function waitForNetworkIdle(page: Page, ms: number): Promise<void> {
    if (ms <= 0) return;
    const idle = page.waitForLoadState('networkidle', { timeout: 0 });
    idle.catch(() => {});
    const timer = delay(ms);
    try {
        await Promise.race([idle, timer]);
    } finally {
        timer.cancel();
    }
}
