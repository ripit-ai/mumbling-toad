import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installedBrowser, requireChromium } from '../test-support/chromium.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import {
    CHROMIUM_MISSING_MESSAGE,
    CHROMIUM_SANDBOX_MESSAGE,
    launchFailure,
    MAX_SCREENSHOT_HEIGHT,
    RenderError,
    Renderer,
    type RenderInput,
    type RendererOptions,
} from './renderer.js';
import type { Viewport } from './types.js';

const TIMEOUT = 30_000;
const medium: Viewport = { preset: 'medium-desktop', width: 1366, height: 768 };
const POLL_FOREVER = `<script>setInterval(() => fetch('/poll'), 100)</script>`;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
    vi.unstubAllEnvs();
    while (cleanups.length) await cleanups.pop()!().catch(() => {});
});

/** The stand-in below is a shell script, which Windows can't start as a program. */
const itWithFake = it.skipIf(process.platform === 'win32');

/**
 * A stand-in Chromium executable: logs each launch's arguments, then runs the real Chromium, or, once
 * `failWith(text)` was called, prints that text to stderr and exits 1.
 */
function fakeChromium() {
    const dir = mkdtempSync(join(tmpdir(), 'renderer-test-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const log = join(dir, 'launches.log');
    const fail = join(dir, 'fail');
    const executablePath = join(dir, 'chrome');
    writeFileSync(
        executablePath,
        `#!/bin/sh\necho "$*" >> '${log}'\nif [ -e '${fail}' ]; then cat '${fail}' >&2; exit 1; fi\nexec '${installedBrowser().executable}' "$@"\n`,
    );
    chmodSync(executablePath, 0o755);
    return {
        executablePath,
        launches: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
        failWith: (text: string) => writeFileSync(fail, `${text}\n`),
    };
}

async function site(routes: Record<string, FixtureRoute> = {}, host?: string): Promise<FixtureSite> {
    const s = await startFixtureSite(routes, host);
    cleanups.push(() => s.close());
    return s;
}

async function launch(opts: Partial<RendererOptions> = {}): Promise<Renderer> {
    const r = await Renderer.launch({
        userAgent: 'TestAgent/1.0',
        viewport: medium,
        blockAssets: false,
        renderWaitMs: 0,
        screenshots: 'off',
        ...opts,
    });
    cleanups.push(() => r.close());
    return r;
}

function input(s: FixtureSite, body: string, extra: Partial<RenderInput> = {}): RenderInput {
    return { url: `${s.url}/`, status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body, ...extra };
}

const paths = (s: FixtureSite) => s.requests.map((r) => r.path);

function pngSize(buf: Buffer): { width: number; height: number } {
    expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function until(cond: () => boolean, ms = 10_000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > end) throw new Error('condition not met in time');
        await new Promise((r) => setTimeout(r, 25));
    }
}

// Test-only access to the live browser, to simulate a crash.
const browserOf = (r: Renderer) => (r as unknown as { running: { browser: Browser } }).running.browser;

async function expectRenderError(p: Promise<unknown>, kind: RenderError['kind']): Promise<void> {
    const err = await p.then(
        () => null,
        (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RenderError);
    expect((err as RenderError).kind).toBe(kind);
}

describe('Renderer', () => {
    beforeAll(requireChromium);

    it('renders JS content from the fetched body without refetching the document', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        const res = await r.render(
            input(
                s,
                `<title>shell</title><body><script>document.title='Rendered';document.body.innerHTML='<h1>Hi</h1><a href="/x">x</a>'</script>`,
            ),
        );
        expect(res.html).toContain('<title>Rendered</title>');
        expect(res.html).toContain('<h1>Hi</h1>');
        expect(res.html).toContain('href="/x"');
        expect(res.clientRedirect).toBeNull();
        expect(res.screenshot).toBeNull();
        expect(paths(s)).not.toContain('/');
    });

    it('keeps a script redirect as clientRedirect without following it', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/next': { body: '<title>next</title>' } });
        const r = await launch();
        const res = await r.render(input(s, `<title>a</title><script>location.href='/next'</script>`));
        expect(res.clientRedirect).toBe(`${s.url}/next`);
        expect(paths(s)).not.toContain('/next');
    });

    it('keeps the document of a page that redirects after load', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/next': { body: '<title>next</title>' } });
        const r = await launch({ renderWaitMs: 1000 });
        const res = await r.render(
            input(s, `<title>a</title><script>addEventListener('load', () => setTimeout(() => {document.title='Set';location.href='/next'}, 50))</script>`),
        );
        expect(res.clientRedirect).toBe(`${s.url}/next`);
        expect(res.html).toContain('<title>Set</title>');
        expect(paths(s)).not.toContain('/next');
    });

    it('keeps the document of a page that redirects while parsing, well inside the navigation timeout', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/next': { body: '<title>next</title>' } });
        const r = await launch({ navigationTimeoutMs: 10_000 });
        const started = Date.now();
        const res = await r.render(input(s, `<html><head><title>Start</title><script>location.href='/next'</script></head><body></body></html>`));
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(res.clientRedirect).toBe(`${s.url}/next`);
        expect(res.html).toContain('<title>Start</title>');
        expect(paths(s)).not.toContain('/next');
    });

    it('keeps the document when the browser acts on a meta refresh', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/m': { body: '<title>m</title>' } });
        const r = await launch({ navigationTimeoutMs: 10_000 });
        const started = Date.now();
        const res = await r.render(input(s, `<html><head><title>Start</title><meta http-equiv="refresh" content="0;url=/m"></head><body><h1>Here</h1></body></html>`));
        expect(Date.now() - started).toBeLessThan(5_000);
        // Under load the page can be read before Chromium acts on the refresh; the engine takes meta refreshes
        // from the DOM either way, so what matters is that the document is kept.
        expect([null, `${s.url}/m`]).toContain(res.clientRedirect);
        expect(res.html).toContain('<title>Start</title>');
        expect(res.html).toContain('http-equiv="refresh"');
        expect(paths(s)).not.toContain('/m');
    });

    it('ignores fragment changes and reloads', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        const hash = await r.render(input(s, `<title>a</title><script>location.hash='#a'</script>`));
        expect(hash.clientRedirect).toBeNull();
        const reload = await r.render(
            input(s, `<title>a</title><script>if (!sessionStorage.x) { sessionStorage.x = 1; location.reload() }</script>`),
        );
        expect(reload.clientRedirect).toBeNull();
    });

    it('does not report a reload as a redirect when the input URL is not normalised', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        const reload = await r.render(
            input(s, `<title>a</title><script>if (!sessionStorage.x) { sessionStorage.x = 1; location.reload() }</script>`, {
                url: `${s.url}/a/..`,
            }),
        );
        expect(reload.clientRedirect).toBeNull();
        const hash = await r.render(input(s, `<title>a</title><script>location.hash='#b'</script>`, { url: `${s.url}#a` }));
        expect(hash.clientRedirect).toBeNull();
    });

    it('keeps the document when a navigation is intercepted just before the navigation timeout', { timeout: TIMEOUT }, async () => {
        // The image holds back `load` past the timeout; the script navigates 300 ms before it, so the
        // 1 s grace after the interception outlasts the timeout.
        const s = await site({ '/slow.png': { body: '', delayMs: 10_000 }, '/next': { body: '<title>next</title>' } });
        const r = await launch({ navigationTimeoutMs: 1500 });
        const res = await r.render(
            input(s, `<html><head><title>Start</title></head><body><img src="/slow.png"><script>setTimeout(() => { location.href = '/next' }, 1200)</script></body></html>`),
        );
        expect(res.clientRedirect).toBe(`${s.url}/next`);
        expect(res.html).toContain('<title>Start</title>');
    });

    it('loads third-party assets from any host', { timeout: TIMEOUT }, async () => {
        const s = await site();
        // Another host by name: `localhost`, on 127.0.0.1. macOS has no 127.0.0.2 unless it is aliased.
        const other = await site({ '/a.js': { headers: { 'content-type': 'text/javascript' }, body: '1' } });
        const otherBase = `http://localhost:${new URL(other.url).port}`;
        const r = await launch();
        await r.render(input(s, `<title>a</title><script src="${otherBase}/a.js"></script>`));
        expect(paths(other)).toContain('/a.js');
    });

    it('blocks images only when blockAssets is on', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/i.png': { headers: { 'content-type': 'image/png' }, body: '' } });
        const body = `<title>a</title><img src="/i.png">`;
        const allow = await launch({ blockAssets: false });
        await allow.render(input(s, body));
        expect(paths(s)).toContain('/i.png');
        s.requests.length = 0;
        const block = await launch({ blockAssets: true });
        await block.render(input(s, body));
        expect(paths(s)).not.toContain('/i.png');
    });

    it('caps the network-idle wait at renderWaitMs', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/poll': { body: '' } });
        const capped = await launch({ renderWaitMs: 1000 });
        const started = Date.now();
        await capped.render(input(s, `<title>a</title>${POLL_FOREVER}`));
        const elapsed = Date.now() - started;
        expect(elapsed).toBeGreaterThanOrEqual(950);
        expect(elapsed).toBeLessThan(1000 + 3000);

        s.requests.length = 0;
        const none = await launch({ renderWaitMs: 0 });
        await none.render(input(s, `<title>a</title>${POLL_FOREVER}`));
        expect(paths(s).filter((p) => p === '/poll').length).toBeLessThanOrEqual(2);
    });

    it('uses the viewport, mobile included', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const body = `<meta name="viewport" content="width=device-width"><title>a</title><script>document.title=String(window.innerWidth)</script>`;
        const mobile = await launch({ viewport: { preset: 'small-mobile', width: 360, height: 640 } });
        expect((await mobile.render(input(s, body))).html).toContain('<title>360</title>');
        const desktop = await launch({ viewport: medium });
        expect((await desktop.render(input(s, body))).html).toContain('<title>1366</title>');
    });

    describe('screenshots', () => {
        const tall = (px: number) => `<title>a</title><body style="margin:0"><div style="height:${px}px"></div></body>`;

        it('takes a viewport screenshot', { timeout: TIMEOUT }, async () => {
            const s = await site();
            const r = await launch({ screenshots: 'viewport' });
            const res = await r.render(input(s, tall(3000)));
            expect(res.screenshotError).toBeNull();
            expect(pngSize(res.screenshot!)).toEqual({ width: 1366, height: 768 });
        });

        it('takes a full-page screenshot', { timeout: TIMEOUT }, async () => {
            const s = await site();
            const r = await launch({ screenshots: 'full-page' });
            const res = await r.render(input(s, tall(3000)));
            expect(res.screenshotError).toBeNull();
            expect(pngSize(res.screenshot!).height).toBe(3000);
        });

        it('takes none when off', { timeout: TIMEOUT }, async () => {
            const s = await site();
            const r = await launch({ screenshots: 'off' });
            const res = await r.render(input(s, tall(3000)));
            expect(res.screenshot).toBeNull();
            expect(res.screenshotError).toBeNull();
        });

        it('returns the html with a screenshot error when the screenshot outlasts its share of the deadline', { timeout: TIMEOUT }, async () => {
            const s = await site();
            const r = await launch({ screenshots: 'full-page', renderWaitMs: 0, postLoadGraceMs: 1000 });
            // Test-only: stand in a screenshot that never finishes.
            (r as unknown as { screenshot: () => Promise<Buffer> }).screenshot = () => new Promise(() => {});
            const started = Date.now();
            const res = await r.render(input(s, '<title>slow shot</title>'));
            expect(Date.now() - started).toBeLessThan(5_000);
            expect(res.html).toContain('<title>slow shot</title>');
            expect(res.screenshot).toBeNull();
            expect(res.screenshotError).toMatch(/screenshot did not finish within \d+ ms/);
        });

        it('clips a full-page screenshot of a very tall page at 16 384 px', { timeout: TIMEOUT }, async () => {
            expect(MAX_SCREENSHOT_HEIGHT).toBe(16384);
            const s = await site();
            const r = await launch({ screenshots: 'full-page' });
            const res = await r.render(input(s, tall(20_000)));
            expect(res.screenshotError).toBeNull();
            expect(pngSize(res.screenshot!).height).toBe(16384);
        });
    });

    it('keeps accented characters of a page fetched as windows-1252', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        const res = await r.render(
            input(s, '<title>Café</title>', { headers: { 'content-type': 'text/html; charset=windows-1252' } }),
        );
        expect(res.html).toContain('<title>Café</title>');
    });

    it('renders normally when the page script throws', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        const res = await r.render(
            input(s, `<title>a</title><script>throw new Error('boom')</script><script>document.title='After'</script>`),
        );
        expect(res.html).toContain('<title>After</title>');
    });

    it('fails renders as crashes when the browser dies, relaunching once', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/poll': { body: '' } });
        const r = await launch({ renderWaitMs: 10_000 });
        const page = input(s, `<title>a</title>${POLL_FOREVER}`);

        const crash = async () => {
            s.requests.length = 0;
            const p = r.render(page);
            p.catch(() => {});
            await until(() => paths(s).includes('/poll'));
            await browserOf(r).close();
            await expectRenderError(p, 'crash');
        };

        await crash();
        expect(r.crashes).toBe(1);
        const ok = await r.render(input(s, '<title>again</title>'));
        expect(ok.html).toContain('<title>again</title>');

        await crash();
        expect(r.crashes).toBe(2);
        await expectRenderError(r.render(input(s, '<title>x</title>')), 'crash');
    });

    itWithFake('counts a failed relaunch as the second crash, sharing one relaunch attempt', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/poll': { body: '' } });
        const fake = fakeChromium();
        const r = await launch({ renderWaitMs: 10_000, executablePath: fake.executablePath });
        const p = r.render(input(s, `<title>a</title>${POLL_FOREVER}`));
        p.catch(() => {});
        await until(() => paths(s).includes('/poll'));
        await browserOf(r).close();
        await expectRenderError(p, 'crash');
        expect(r.crashes).toBe(1);

        fake.failWith('simulated launch failure');
        const before = fake.launches().length;
        await Promise.all([
            expectRenderError(r.render(input(s, '<title>x</title>')), 'crash'),
            expectRenderError(r.render(input(s, '<title>y</title>')), 'crash'),
        ]);
        expect(r.crashes).toBe(2);
        expect(fake.launches().length).toBe(before + 1);
        await expectRenderError(r.render(input(s, '<title>z</title>')), 'crash');
        expect(fake.launches().length).toBe(before + 1);
    });

    itWithFake('launches Chromium sandboxed unless MUMBLING_TOAD_NO_SANDBOX=1', { timeout: TIMEOUT }, async () => {
        const fake = fakeChromium();
        await launch({ executablePath: fake.executablePath });
        expect(fake.launches()[0]).not.toContain('--no-sandbox');

        vi.stubEnv('MUMBLING_TOAD_NO_SANDBOX', '1');
        await launch({ executablePath: fake.executablePath });
        expect(fake.launches()[1]).toContain('--no-sandbox');
    });

    itWithFake('names the opt-out when the sandbox cannot start', { timeout: TIMEOUT }, async () => {
        const fake = fakeChromium();
        fake.failWith('[FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! See https://chromium.googlesource.com/');
        const err = await launch({ executablePath: fake.executablePath }).then(
            () => null,
            (e: unknown) => e as Error,
        );
        expect(err?.message).toBe(CHROMIUM_SANDBOX_MESSAGE);
        expect(CHROMIUM_SANDBOX_MESSAGE).toContain('MUMBLING_TOAD_NO_SANDBOX=1');
    });

    it('closes pop-ups without letting them reach the network', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/popup': { body: '<title>popup</title>' } });
        const r = await launch({ renderWaitMs: 500 });
        const res = await r.render(input(s, `<title>a</title><script>window.open('/popup')</script>`));
        expect(res.html).toContain('<title>a</title>');
        expect(paths(s)).not.toContain('/popup');
    });

    it('keeps no cookies between renders', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch();
        await r.render(input(s, `<title>a</title><script>document.cookie = 'seen=1; max-age=3600'</script>`));
        const res = await r.render(input(s, `<title>a</title><script>document.title = 'cookies:' + document.cookie</script>`));
        expect(res.html).toContain('<title>cookies:</title>');
    });

    it('fails a page whose script hangs after load, within the deadline', { timeout: TIMEOUT }, async () => {
        const s = await site();
        const r = await launch({ renderWaitMs: 200, postLoadGraceMs: 1000 });
        const started = Date.now();
        await expectRenderError(
            r.render(input(s, `<title>a</title><script>addEventListener('load', () => setTimeout(() => { while (true) {} }, 0))</script>`)),
            'page',
        );
        expect(Date.now() - started).toBeLessThan(200 + 1000 + 6000);
        const ok = await r.render(input(s, '<title>after</title>'));
        expect(ok.html).toContain('<title>after</title>');
    });

    it('fails a render in flight as closed when the renderer is closed', { timeout: TIMEOUT }, async () => {
        const s = await site({ '/poll': { body: '' } });
        const r = await launch({ renderWaitMs: 10_000 });
        const p = r.render(input(s, `<title>a</title>${POLL_FOREVER}`));
        p.catch(() => {});
        await until(() => paths(s).includes('/poll'));
        await r.close();
        await expectRenderError(p, 'closed');
        expect(r.crashes).toBe(0);
    });

    it('a second close() waits for the browser to close', { timeout: TIMEOUT }, async () => {
        const r = await launch();
        const browser = browserOf(r);
        const first = r.close();
        await r.close();
        expect(browser.isConnected()).toBe(false);
        await first;
    });

    it('says which libraries the system lacks, and how to install them when Playwright knows', () => {
        // Playwright 1.63.0's wording, in its box.
        const boxed = (lines: string[]) => new Error(`browserType.launch: \n╔══════╗\n${lines.map((l) => `║ ${l.padEnd(80)} ║`).join('\n')}\n╚══════╝`);
        const head = 'Host system is missing dependencies to run browsers.';
        expect(launchFailure(boxed([head, 'Please install them with the following command:', '', '    sudo npx playwright install-deps', '',
            'Alternatively, use apt:', '    sudo apt-get install libnss3\\', '        libgbm1', '', '<3 Playwright Team'])).message)
            .toBe('The browser needs system libraries that are not installed. Install them with: sudo apt-get install libnss3 libgbm1');
        expect(launchFailure(boxed([head, 'Missing libraries:', '    libnss3.so', '    libgbm.so.1'])).message)
            .toBe('The browser needs system libraries that are not installed: libnss3.so, libgbm.so.1');
    });

    it('gives any other launch failure as one line', () => {
        const err = new Error('browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n\n<launching> /x/chrome --a --b');
        expect(launchFailure(err).message).toBe('The browser could not start: Target page, context or browser has been closed');
    });

    it('reports a missing Chromium with the install command', { timeout: TIMEOUT }, async () => {
        await expect(launch({ executablePath: '/nonexistent/chrome' })).rejects.toThrow(
            new Error(CHROMIUM_MISSING_MESSAGE),
        );
    });
});
