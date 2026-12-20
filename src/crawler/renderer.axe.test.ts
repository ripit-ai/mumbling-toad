import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { requireChromium } from '../test-support/chromium.js';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { Renderer, type RendererOptions, type RenderResult } from './renderer.js';

const TIMEOUT = 60_000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!().catch(() => {});
});

async function render(body: string, opts: Partial<RendererOptions> = {}, headers: Record<string, string> = {}, routes: Record<string, FixtureRoute> = {}): Promise<RenderResult & { site: FixtureSite }> {
    const site = await startFixtureSite(routes);
    const renderer = await Renderer.launch({
        userAgent: 'TestAgent/1.0', viewport: { preset: 'medium-desktop', width: 1366, height: 768 }, blockAssets: false, renderWaitMs: 1000,
        screenshots: 'off', accessibility: true, ...opts,
    });
    cleanups.push(() => site.close(), () => renderer.close());
    return { ...(await renderer.render({ url: `${site.url}/`, status: 200, headers: { 'content-type': 'text/html', ...headers }, body })), site };
}
const page = (body: string, head = '') => `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body><main><h1>T</h1>${body}</main></body></html>`;
const rules = (r: RenderResult) => r.accessibility?.violations.map((v) => `${v.rule} ${v.count}`);

describe('Renderer with accessibility checks', () => {
    beforeAll(requireChromium);

    it('reports what is wrong in the rendered page', async () => {
        const r = await render(page(`<p style="color:#aaa;background:#fff">Faint</p><script>
            for (let i = 0; i < 5; i++) document.querySelector('main').insertAdjacentHTML('beforeend', '<a href="/' + i + '"\\n  class="i"><svg></svg></a>');
        </script>`));
        expect(r.accessibilityError).toBeNull();
        expect(r.accessibility).toEqual({ engine: 'axe', violations: [
            { rule: 'color-contrast', count: 1, samples: ['<p style="color:#aaa;background:#fff">Faint</p>'] },
            { rule: 'link-name', count: 5, samples: [0, 1, 2].map((i) => `<a href="/${i}" class="i"><svg></svg></a>`) },
        ] });
    }, TIMEOUT);

    it('is clean for a good page, and does nothing when off', async () => {
        expect(rules(await render(page('<a href="/x">Text</a>')))).toEqual([]);
        expect(await render(page('<a href="/x"></a>'), { accessibility: false })).toMatchObject({ accessibility: null, accessibilityError: null });
    }, TIMEOUT);

    it('works whatever the page does to its own world, and leaves no trace in it', async () => {
        const r = await render(page('<a href="/x"></a>', `<script>
            window.axe = 'mine'; window.define = () => { document.title = 'defined' }; define.amd = true;
            Array.prototype.map = Array.prototype.filter = () => { throw new Error('mine') }; JSON.stringify = JSON.parse = null;
            setInterval(() => { if (window.axe !== 'mine') fetch('/changed') }, 5);
        </script>`), {}, { 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; connect-src *" });
        expect(r.accessibilityError).toBeNull();
        expect(rules(r)).toEqual(['link-name 1']);
        expect(r.html).toContain('<title>T</title>');
        expect(r.html).not.toContain('axe-');
        expect(r.site.requests.map((q) => q.path)).not.toContain('/changed');
    }, TIMEOUT);

    it('leaves iframes out and fetches nothing of its own', async () => {
        const r = await render(page('<iframe title="f" srcdoc="<a href=1></a>"></iframe>', '<link rel="stylesheet" href="/a.css">'), {}, {}, {
            '/a.css': { body: 'p{}', headers: { 'content-type': 'text/css' } },
        });
        expect(rules(r)).toEqual([]);
        expect(r.site.requests.filter((q) => q.path === '/a.css')).toHaveLength(1);
    }, TIMEOUT);

    it('keeps the page when the check runs out of time', async () => {
        const r = await render(page('<p>Text</p>'), { accessibilityTimeoutMs: 1 });
        expect(r.html).toContain('<p>Text</p>');
        expect(r.accessibility).toBeNull();
        expect(r.accessibilityError).toMatch(/did not finish within 1 ms/);
    }, TIMEOUT);
});
