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
import { mergeCookies } from '../credentials/http-client.js';
import type { Credentials } from '../credentials/resolve.js';
import { runAxe } from './axe.js';
import type { AccessibilityResult, ScreenshotMode, Viewport } from './types.js';
import { isMobileViewport } from './viewports.js';

export const CHROMIUM_MISSING_MESSAGE = 'JavaScript rendering needs a browser that is not installed: run mumbling-toad --install-browser';

export const CHROMIUM_SANDBOX_MESSAGE =
    'Chromium could not start its sandbox: enable it on this system (e.g. allow unprivileged user namespaces), or set MUMBLING_TOAD_NO_SANDBOX=1 to run Chromium without it';

/** Chromium cannot capture a taller image: full-page screenshots are clipped to it. */
export const MAX_SCREENSHOT_HEIGHT = 16384;

/** Default cap on the page load (to `load`). The engine sizes its handler timeout from these. */
export const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
/** Default time after `load` (on top of `renderWaitMs`) for the wait, screenshot and content. */
export const DEFAULT_POST_LOAD_GRACE_MS = 30_000;
/** Default time for axe-core, after everything else was read. */
export const DEFAULT_ACCESSIBILITY_TIMEOUT_MS = 30_000;
/** How long closing a render's context may take before it is abandoned. */
export const CONTEXT_CLOSE_TIMEOUT_MS = 5_000;
const SCREENSHOT_TIMEOUT_MS = 30_000;
/** Part of the post-load deadline kept back from the screenshot for reading the DOM, at most. */
const CONTENT_RESERVE_MS = 5_000;
const DISCONNECT_GRACE_MS = 2_000;
/** After a later main-frame navigation is intercepted, how long `load` may still take before the DOM is read as it stands. */
const REDIRECT_LOAD_GRACE_MS = 1_000;
// These match Playwright's error wording, checked against Playwright 1.63.0: re-check them when upgrading.
const TARGET_CLOSED = /target page, context or browser has been closed|browser has been closed/i;
const MISSING_EXECUTABLE = /executable doesn't exist/i;
const MISSING_LIBRARIES = /missing dependencies to run browsers/i;
const SANDBOX_FAILED = /sandboxing failed|no usable sandbox/i;
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
const DROPPED_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie']);

export interface RendererOptions {
    userAgent: string;
    viewport: Viewport;
    blockAssets: boolean;
    renderWaitMs: number;
    screenshots: ScreenshotMode;
    /** Run axe-core in the page. */
    accessibility?: boolean;
    /** Cap on axe-core. Default 30 000 ms. */
    accessibilityTimeoutMs?: number;
    /** Added to the page's own requests, where they cover the URL. */
    credentials?: Credentials | null;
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
    /** Null when off or failed; a failure never fails the render. */
    accessibility: AccessibilityResult | null;
    accessibilityError: string | null;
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

/** The URL parsed (so equivalent spellings compare equal) without its fragment; the raw text if it doesn't parse. */
function withoutFragment(url: string): string {
    try {
        const parsed = new URL(url);
        parsed.hash = '';
        return parsed.href;
    } catch {
        return url.split('#', 1)[0]!;
    }
}

/**
 * Add the credentials to the page's requests, deciding on each redirect hop's own URL. Playwright's
 * `route.continue({ headers })` can't do this: it repeats added headers after a redirect, even to another site.
 * Only the page itself and frames showing a covered URL get them: a frame from elsewhere could misuse them. (The
 * client certificate can't be told apart by frame; Chromium presents it to its own hosts for the whole page.)
 */
async function addCredentials(context: BrowserContext, page: Page, credentials: Credentials): Promise<void> {
    const session = await context.newCDPSession(page);
    /** Frames showing a URL the credentials don't cover. */
    const foreign = new Set<string>();
    const mark = (frameId: string, isForeign: boolean) => void (isForeign ? foreign.add(frameId) : foreign.delete(frameId));
    // A new, blank or srcdoc frame belongs to the frame that made it. A foreign frame stays foreign on any URL that
    // names no host (data:, blob:, about:), because it may have moved there itself.
    session.on('Page.frameAttached', ({ frameId, parentFrameId }) => mark(frameId, foreign.has(parentFrameId)));
    session.on('Page.frameNavigated', ({ frame }) => {
        mark(frame.id, /^https?:/i.test(frame.url)
            ? !credentials.covers(frame.url)
            : foreign.has(frame.id) || (frame.parentId !== undefined && foreign.has(frame.parentId)));
    });
    await session.send('Page.enable');
    session.on('Fetch.requestPaused', ({ requestId, request, frameId }) => {
        const extra = foreign.has(frameId) ? null : credentials.headersFor(request.url);
        let headers: { name: string; value: string }[] | undefined;
        if (extra) {
            const merged = new Map(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
            for (const [name, value] of Object.entries(extra)) merged.set(name, name === 'cookie' ? mergeCookies(merged.get(name), value) : value);
            headers = [...merged].map(([name, value]) => ({ name, value }));
        }
        // The page may be closing, or the request already gone.
        session.send('Fetch.continueRequest', { requestId, ...(headers ? { headers } : {}) }).catch(() => {});
    });
    await session.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
}

/**
 * One headless Chromium per crawl; a fresh context (no cookies, storage or service workers carried over)
 * and one page per render. Relaunches once after a crash.
 */
export class Renderer {
    private running: Running | null = null;
    private relaunching: Promise<Running> | null = null;
    private closing = false;
    private closed: Promise<void> | null = null;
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
            context = await running.browser.newContext({ ...this.contextOptions, ...this.certificatesFor(input.url) });
            return await this.renderIn(context, input);
        } catch (err) {
            throw await this.classify(err, running);
        } finally {
            if (context) await closeWithin(context, CONTEXT_CLOSE_TIMEOUT_MS);
        }
    }

    /** The page's credentials. A page on another host gets none: its scripts could use them against the covered one. */
    private credentialsFor(url: string): Credentials | null {
        return this.opts.credentials?.covers(url) ? this.opts.credentials : null;
    }

    private certificatesFor(url: string): Pick<BrowserContextOptions, 'clientCertificates'> {
        const certificates = this.credentialsFor(url)?.certificateOrigins() ?? [];
        return certificates.length > 0 ? { clientCertificates: certificates.map(({ origin, certificate }) => ({ origin, ...certificate })) } : {};
    }

    /** Closes the browser. Every call returns the same promise, settled once the browser has closed. */
    close(): Promise<void> {
        this.closed ??= this.shutDown();
        return this.closed;
    }

    private async shutDown(): Promise<void> {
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
        const credentials = this.credentialsFor(input.url);
        if (credentials) await addCredentials(context, loaded, credentials);
        // Registered after our page exists: any later page in the context is a pop-up. Close it (the route
        // above has already aborted its navigation).
        context.on('page', (other) => {
            if (other !== loaded) void other.close().catch(() => {});
        });
        await this.load(loaded, input.url, navigated);

        // A script that loops after load would hang content() and the screenshot: bound the whole phase.
        const grace = this.opts.postLoadGraceMs ?? DEFAULT_POST_LOAD_GRACE_MS;
        const deadlineMs = Math.max(0, this.opts.renderWaitMs) + grace;
        const deadlineAt = Date.now() + deadlineMs;
        const { html, screenshot, screenshotError } = await withDeadline(
            this.afterLoad(loaded, deadlineAt, Math.min(CONTENT_RESERVE_MS, grace / 2)),
            deadlineMs,
            () => new RenderError('page', `render did not finish within ${deadlineMs} ms after load`),
        );
        let accessibility: AccessibilityResult | null = null;
        let accessibilityError: string | null = null;
        if (this.opts.accessibility) {
            const budget = this.opts.accessibilityTimeoutMs ?? DEFAULT_ACCESSIBILITY_TIMEOUT_MS;
            try {
                accessibility = await withDeadline(runAxe(context, loaded), budget, () => new Error(`it did not finish within ${budget} ms`));
            } catch (err) {
                accessibilityError = message(err);
            }
        }
        return { html, clientRedirect, screenshot, screenshotError, accessibility, accessibilityError };
    }

    /**
     * Navigate to the document and wait for `load`. A navigation the page starts while still loading stops
     * its load, so once one is intercepted, `load` gets a short grace and the DOM is then read as it stands
     * (even if `load` times out during that grace).
     */
    private async load(page: Page, url: string, navigated: Promise<void>): Promise<void> {
        const timeout = this.opts.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
        const started = Date.now();
        let intercepted = false;
        void navigated.then(() => (intercepted = true));
        await page.goto(url, { waitUntil: 'commit', timeout });
        const loaded = page.waitForLoadState('load', { timeout: Math.max(1, timeout - (Date.now() - started)) });
        loaded.catch(() => {});
        let grace: ReturnType<typeof delay> | undefined;
        try {
            await Promise.race([
                // Once a navigation was intercepted, the grace below decides when the DOM is read.
                loaded.catch((err: unknown) => {
                    if (!intercepted) throw err;
                    return new Promise<void>(() => {});
                }),
                navigated.then(async () => {
                    grace = delay(REDIRECT_LOAD_GRACE_MS);
                    // `load` ends the grace early; its timeout does not: the DOM is read once the grace is over.
                    await Promise.race([loaded, grace]).catch(() => grace);
                }),
            ]);
        } finally {
            grace?.cancel();
        }
    }

    /**
     * Network-idle wait, screenshot, then the DOM. The screenshot must finish `reserveMs` before
     * `deadlineAt`, so a slow one becomes a screenshot error and the DOM is still read in time.
     */
    private async afterLoad(page: Page, deadlineAt: number, reserveMs: number): Promise<Pick<RenderResult, 'html' | 'screenshot' | 'screenshotError'>> {
        await waitForNetworkIdle(page, this.opts.renderWaitMs);

        let screenshot: Buffer | null = null;
        let screenshotError: string | null = null;
        if (this.opts.screenshots !== 'off') {
            const budget = Math.floor(Math.min(SCREENSHOT_TIMEOUT_MS, deadlineAt - reserveMs - Date.now()));
            try {
                if (budget <= 0) throw new Error('no time left for a screenshot');
                screenshot = await withDeadline(
                    this.screenshot(page, budget),
                    budget,
                    () => new Error(`screenshot did not finish within ${budget} ms`),
                );
            } catch (err) {
                screenshotError = message(err);
            }
        }

        return { html: await page.content(), screenshot, screenshotError };
    }

    private async screenshot(page: Page, timeout: number): Promise<Buffer> {
        if (this.opts.screenshots === 'viewport') return page.screenshot({ timeout });
        const { width, height } = await page.evaluate(() => {
            const root = document.documentElement;
            return {
                width: Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0),
                height: Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0),
            };
        });
        if (height <= MAX_SCREENSHOT_HEIGHT) return page.screenshot({ fullPage: true, timeout });
        return page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width, height: MAX_SCREENSHOT_HEIGHT }, timeout });
    }
}

/** Why the browser did not start, in words that help; other errors unchanged. */
export function launchFailure(err: unknown): Error {
    const text = message(err);
    if (MISSING_EXECUTABLE.test(text)) return new Error(CHROMIUM_MISSING_MESSAGE, { cause: err });
    if (SANDBOX_FAILED.test(text)) return new Error(CHROMIUM_SANDBOX_MESSAGE, { cause: err });
    if (MISSING_LIBRARIES.test(text)) return new Error(librariesMessage(text), { cause: err });
    // The rest is the browser's whole command line and log.
    const line = text.replace(/^browserType\.launch:\s*/, '').split('\n')[0]!.trim();
    return new Error(`The browser could not start: ${line}`, { cause: err });
}

/** Playwright's boxed, many-line error as one line: its apt-get command, else the libraries it lists. */
function librariesMessage(text: string): string {
    const lines = text.replace(/[║╔╚╗╝═]/g, '').split('\n').map((l) => l.trim());
    const base = 'The browser needs system libraries that are not installed';
    const apt = /(?:sudo )?apt-get install [^<]+/.exec(lines.join(' '))?.[0].replace(/[\\\s]+/g, ' ').trim();
    if (apt) return `${base}. Install them with: ${apt}`;
    const listed = lines.slice(lines.indexOf('Missing libraries:') + 1).filter((l) => /^lib\S+$/.test(l));
    return listed.length > 0 ? `${base}: ${listed.join(', ')}` : base;
}

/** Start the headless browser; rejects as `launchFailure` words it. */
export async function launchBrowser(executablePath?: string): Promise<Browser> {
    try {
        return await chromium.launch({
            headless: true,
            executablePath,
            chromiumSandbox: process.env['MUMBLING_TOAD_NO_SANDBOX'] !== '1',
        });
    } catch (err) {
        throw launchFailure(err);
    }
}

async function start(opts: RendererOptions): Promise<Running> {
    const browser = await launchBrowser(opts.executablePath);
    const gone = new Promise<void>((resolve) => browser.once('disconnected', () => resolve()));
    return { browser, gone };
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
