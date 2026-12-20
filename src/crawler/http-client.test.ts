import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { CheerioCrawler, Configuration, log, Session, SessionPool, type CheerioCrawlingContext } from 'crawlee';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startFixtureSite, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import {
    fetchMetrics,
    isHtmlType,
    ManualRedirectHttpClient,
    MAX_ROBOTS_REDIRECTS,
    needsShim,
    ORIGINAL_CONTENT_TYPE_HEADER,
    originalContentType,
} from './http-client.js';

interface Seen {
    url: string;
    loadedUrl: string | undefined;
    status: number;
    originalContentType: string;
    location: string | null;
}

const BOT_UA = 'MumblingToadTest/1.0 (+https://example.test/bot)';
const html = (title: string): FixtureRoute => ({ body: `<html><head><title>${title}</title></head><body></body></html>` });

describe('isHtmlType / needsShim / originalContentType', () => {
    it('recognizes HTML and XHTML only', () => {
        expect(isHtmlType('text/html')).toBe(true);
        expect(isHtmlType('Text/HTML; charset=utf-8')).toBe(true);
        expect(isHtmlType('application/xhtml+xml')).toBe(true);
        expect(isHtmlType('application/pdf')).toBe(false);
        expect(isHtmlType('text/plain')).toBe(false);
        // No content type: treated as HTML (the pre-Part-B default).
        expect(isHtmlType('')).toBe(true);
    });

    it('shims redirects, 429, 5xx and non-HTML; leaves HTML 2xx/4xx alone', () => {
        expect(needsShim(200, 'text/html')).toBe(false);
        expect(needsShim(404, 'text/html')).toBe(false);
        expect(needsShim(403, 'text/html; charset=utf-8')).toBe(false);
        expect(needsShim(301, 'text/html')).toBe(true);
        expect(needsShim(308, '')).toBe(true);
        expect(needsShim(429, 'text/html')).toBe(true);
        expect(needsShim(500, 'text/html')).toBe(true);
        expect(needsShim(503, 'text/html')).toBe(true);
        expect(needsShim(200, 'application/pdf')).toBe(true);
        expect(needsShim(200, '')).toBe(false);
    });

    it('reads the shim header first, then content-type, then empty', () => {
        expect(
            originalContentType(
                new Response('', { headers: { 'content-type': 'text/html', [ORIGINAL_CONTENT_TYPE_HEADER]: 'image/png' } }),
            ),
        ).toBe('image/png');
        expect(originalContentType(new Response('', { headers: { 'content-type': 'text/html; charset=utf-8' } }))).toBe(
            'text/html; charset=utf-8',
        );
        const bare = new Response(new Uint8Array(0));
        bare.headers.delete('content-type');
        expect(originalContentType(bare)).toBe('');
    });
});

describe('ManualRedirectHttpClient client hints', () => {
    it("drops impit's Chrome client hints only when a user-agent is forced", async () => {
        const site = await startFixtureSite({ '/': html('home') });
        try {
            const chrome = () => new Session({ fingerprint: { browser: 'chrome', platform: 'windows', device: 'desktop' } });
            const send = async (client: ManualRedirectHttpClient) => {
                const res = await client.sendRequest(new Request(`${site.url}/`), { session: chrome() });
                await res.body?.cancel();
                return site.requests.at(-1)!.headers;
            };
            const plain = await send(new ManualRedirectHttpClient());
            expect(plain['sec-ch-ua']).toBeDefined(); // the profile does send them
            const bot = await send(new ManualRedirectHttpClient(undefined, { userAgent: BOT_UA }));
            expect(bot['user-agent']).toBe(BOT_UA);
            expect(Object.keys(bot).filter((h) => h.startsWith('sec-ch-ua'))).toEqual([]);
        } finally {
            await site.close();
        }
    });
});

describe('ManualRedirectHttpClient in a CheerioCrawler', () => {
    let site: FixtureSite | undefined;

    beforeAll(() => {
        log.setLevel(log.LEVELS.OFF);
    });

    afterEach(async () => {
        await site?.close();
        site = undefined;
    });

    async function crawl(
        routes: Record<string, FixtureRoute | ((req: IncomingMessage) => FixtureRoute)>,
        startPaths: string[],
        opts: {
            client?: ManualRedirectHttpClient;
            hookUserAgent?: string;
            robots?: boolean;
            onSeen?: (ctx: CheerioCrawlingContext, seen: Seen) => Promise<void>;
        } = {},
    ) {
        site = await startFixtureSite(routes);
        const seen: Seen[] = [];
        const failed: string[] = [];
        const crawler = new CheerioCrawler({
            httpClient: opts.client ?? new ManualRedirectHttpClient(),
            configuration: new Configuration({ persistStorage: false }),
            // One session, so cookies set on one response are sent on the next request (as a browser would).
            sessionPool: new SessionPool({ maxPoolSize: 1 }),
            ignoreHttpErrorStatusCodes: [429, ...Array.from({ length: 100 }, (_, i) => 500 + i)],
            blockedStatusCodes: [],
            maxRequestRetries: 0,
            ignoreTlsErrors: true,
            ...(opts.robots ? { respectRobotsTxtFile: { userAgent: 'MumblingToadTest' } } : {}),
            preNavigationHooks: opts.hookUserAgent
                ? [
                      ({ request }) => {
                          request.headers = { ...request.headers, 'user-agent': opts.hookUserAgent! };
                      },
                  ]
                : [],
            requestHandler: async (ctx) => {
                const { request, response } = ctx;
                const entry: Seen = {
                    url: request.url,
                    loadedUrl: request.loadedUrl,
                    status: response.status,
                    originalContentType: originalContentType(response),
                    location: response.headers.get('location'),
                };
                seen.push(entry);
                await opts.onSeen?.(ctx, entry);
            },
            failedRequestHandler: ({ request }) => {
                failed.push(request.url);
            },
        });
        await crawler.run(startPaths.map((p) => `${site!.url}${p}`));
        const byPath = new Map(seen.map((s) => [new URL(s.url).pathname, s]));
        const fetched = site.requests.map((r) => r.path);
        return { seen, byPath, failed, fetched, site };
    }

    it('returns a 301 to the handler without following it', async () => {
        const { byPath, failed, fetched, site } = await crawl(
            { '/old': { status: 301, headers: { location: '/new' } }, '/new': html('new') },
            ['/old'],
        );
        expect(failed).toEqual([]);
        const old = byPath.get('/old');
        expect(old).toMatchObject({ status: 301, location: '/new' });
        expect(old!.loadedUrl).toBe(`${site.url}/old`);
        expect(fetched).not.toContain('/new');
    });

    it('does not download a large non-HTML body and reports its real content type', async () => {
        // More than the system's network buffers hold, or the server could finish sending unread data.
        const big = 'x'.repeat(32 * 1024 * 1024);
        const { byPath, failed, site } = await crawl(
            { '/doc.pdf': { status: 404, headers: { 'content-type': 'application/pdf' }, body: big } },
            ['/doc.pdf'],
        );
        expect(failed).toEqual([]);
        expect(byPath.get('/doc.pdf')).toMatchObject({ status: 404, originalContentType: 'application/pdf' });
        // The crawler is done; wait for the server to observe the client's close.
        const req = site.requests.find((r) => r.path === '/doc.pdf')!;
        for (let i = 0; i < 100 && req.writableFinished === undefined; i++) await new Promise((r) => setTimeout(r, 20));
        expect(req.writableFinished).toBe(false);
    });

    it('hands 500 and 429 to the request handler, not failedRequestHandler', async () => {
        const { byPath, failed } = await crawl(
            { '/err': { status: 500, body: 'boom' }, '/limit': { status: 429, headers: { 'retry-after': '1' } } },
            ['/err', '/limit'],
        );
        expect(failed).toEqual([]);
        expect(byPath.get('/err')?.status).toBe(500);
        expect(byPath.get('/limit')?.status).toBe(429);
    });

    it('hands a 403 HTML page to the request handler', async () => {
        const { byPath, failed } = await crawl({ '/denied': { status: 403, body: '<html>no</html>' } }, ['/denied']);
        expect(failed).toEqual([]);
        expect(byPath.get('/denied')).toMatchObject({ status: 403, originalContentType: 'text/html; charset=utf-8' });
    });

    it('keeps a Set-Cookie from a 3xx in the session for the manually enqueued target', async () => {
        const { byPath, failed, site } = await crawl(
            { '/set': { status: 301, headers: { location: '/check', 'set-cookie': 'a=1; Path=/' } }, '/check': html('c') },
            ['/set'],
            {
                onSeen: async (ctx, s) => {
                    if (s.location) await ctx.addRequests([new URL(s.location, s.url).toString()]);
                },
            },
        );
        expect(failed).toEqual([]);
        expect(byPath.get('/check')?.status).toBe(200);
        const check = site.requests.find((r) => r.path === '/check');
        expect(check?.headers['cookie']).toBe('a=1');
    });

    it('sends the user-agent set in a pre-navigation hook unchanged', async () => {
        const { site } = await crawl({ '/': html('home') }, ['/'], { hookUserAgent: BOT_UA });
        expect(site.requests.find((r) => r.path === '/')?.headers['user-agent']).toBe(BOT_UA);
    });

    it('forces the configured user-agent on robots.txt and pages, and still honors robots.txt rules', async () => {
        const { fetched, byPath, site } = await crawl(
            {
                '/robots.txt': {
                    headers: { 'content-type': 'text/plain' },
                    body: 'User-agent: MumblingToadTest\nDisallow: /private',
                },
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            { client: new ManualRedirectHttpClient(undefined, { userAgent: BOT_UA }), robots: true },
        );
        const robots = site.requests.find((r) => r.path === '/robots.txt');
        expect(robots?.headers['user-agent']).toBe(BOT_UA);
        expect(site.requests.find((r) => r.path === '/')?.headers['user-agent']).toBe(BOT_UA);
        expect(byPath.get('/')?.status).toBe(200);
        // The robots.txt body (text/plain) was read, not shimmed away, so its Disallow applies.
        expect(fetched).not.toContain('/private');
        // No browser client hints contradicting the bot user-agent.
        for (const r of site.requests) {
            expect(Object.keys(r.headers).filter((h) => h.startsWith('sec-ch-ua'))).toEqual([]);
        }
    });

    const ROBOTS = { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' };

    it('follows a same-host robots.txt redirect (default policy) and applies its rules', async () => {
        const { fetched } = await crawl(
            {
                '/robots.txt': { status: 301, headers: { location: '/robots-real.txt' } },
                '/robots-real.txt': ROBOTS,
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            { robots: true },
        );
        expect(fetched).toContain('/robots-real.txt');
        expect(fetched).not.toContain('/private');
    });

    it('refuses a robots.txt redirect to another host by default: never requested, the crawl allows everything', async () => {
        // The fixture listens on 127.0.0.1; `localhost` names the same server under another host name.
        const { fetched } = await crawl(
            {
                '/robots.txt': (req) => ({
                    status: 301,
                    headers: { location: `http://localhost:${req.socket.localPort}/robots-real.txt` },
                }),
                '/robots-real.txt': ROBOTS,
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            { robots: true },
        );
        expect(fetched).not.toContain('/robots-real.txt');
        expect(fetched).toContain('/private');
    });

    it('refuses a robots.txt redirect the allowRedirect policy rejects', async () => {
        const asked: string[] = [];
        const { fetched } = await crawl(
            {
                '/robots.txt': { status: 302, headers: { location: '/robots-real.txt' } },
                '/robots-real.txt': ROBOTS,
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            {
                robots: true,
                client: new ManualRedirectHttpClient(undefined, { allowRedirect: (url) => (asked.push(url), false) }),
            },
        );
        expect(asked).toEqual([expect.stringMatching(/\/robots-real\.txt$/)]);
        expect(fetched).not.toContain('/robots-real.txt');
        expect(fetched).toContain('/private');
    });

    it('refuses a non-http(s) robots.txt Location', async () => {
        const { fetched } = await crawl(
            {
                '/robots.txt': { status: 301, headers: { location: 'ftp://example.com/robots.txt' } },
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            { robots: true, client: new ManualRedirectHttpClient(undefined, { allowRedirect: () => true }) },
        );
        expect(fetched).toContain('/private');
    });

    it(`stops after ${MAX_ROBOTS_REDIRECTS} robots.txt redirect hops and allows everything`, async () => {
        const { fetched } = await crawl(
            {
                '/robots.txt': { status: 301, headers: { location: '/r1' } },
                '/r1': { status: 301, headers: { location: '/robots.txt' } },
                '/': html('home'),
                '/private': html('private'),
            },
            ['/', '/private'],
            { robots: true },
        );
        expect(fetched.filter((p) => p === '/robots.txt' || p === '/r1')).toHaveLength(MAX_ROBOTS_REDIRECTS + 1);
        expect(fetched).toContain('/private');
    });
});

describe('fetchMetrics', () => {
    const sites: FixtureSite[] = [];
    afterEach(async () => {
        await Promise.all(sites.splice(0).map((s) => s.close()));
    });
    const site = async (routes: Record<string, FixtureRoute>) => {
        const s = await startFixtureSite(routes);
        sites.push(s);
        return s;
    };
    const get = async (route: FixtureRoute) => {
        const s = await site({ '/p': route });
        return { s, res: await new ManualRedirectHttpClient().sendRequest(new Request(`${s.url}/p`)) };
    };

    it('counts uncompressed bytes of a gzipped, non-ASCII body', async () => {
        const body = `<html><body>${'é'.repeat(50_000)}</body></html>`;
        const { res } = await get({ headers: { 'content-encoding': 'gzip' }, body: gzipSync(body) });
        expect(await res.text()).toBe(body);
        expect(fetchMetrics(res)!.htmlBytes).toBe(Buffer.byteLength(body));
    });

    it('times the headers, then the end of the body', async () => {
        const server = createServer((_req, res) => {
            setTimeout(() => {
                res.writeHead(200, { 'content-type': 'text/html' });
                res.write('<p>');
                setTimeout(() => res.end('x</p>'), 200);
            }, 100);
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        try {
            const { port } = server.address() as AddressInfo;
            const res = await new ManualRedirectHttpClient().sendRequest(new Request(`http://127.0.0.1:${port}/`));
            await res.text();
            const m = fetchMetrics(res)!;
            expect(m.ttfbMs).toBeGreaterThanOrEqual(90);
            // Lower bounds only: a busy machine can delay either reading, never shorten it.
            expect(m.totalMs).toBeGreaterThanOrEqual(290);
        } finally {
            server.closeAllConnections();
            server.close();
        }
    });

    it.each<[string, FixtureRoute]>([
        ['a redirect', { status: 301, headers: { location: '/x' } }],
        ['a PDF', { headers: { 'content-type': 'application/pdf' }, body: '%PDF' }],
    ])('has no size for %s', async (_name, route) => {
        const m = fetchMetrics((await get(route)).res)!;
        expect(m.htmlBytes).toBeNull();
        expect(m.totalMs).toBe(m.ttfbMs);
    });

    it('handles an HTML response without a body', async () => {
        const { res } = await get({ status: 204 });
        expect(await res.text()).toBe('');
        expect(res.status).toBe(204);
        expect(fetchMetrics(res)!.htmlBytes).toBe(0);
    });

    it('measures a response without a content type', async () => {
        const { res } = await get({ headers: { 'content-type': null }, body: '<p>x</p>' });
        await res.text();
        expect(fetchMetrics(res)!.htmlBytes).toBe(8);
    });

    it('cancelling the body stops the download', async () => {
        // Aborting ends impit's download, as crawlee does when a body outlives the navigation timeout.
        const s = await site({ '/p': { body: '<p>', neverEnd: true } });
        const stop = new AbortController();
        const res = await new ManualRedirectHttpClient().sendRequest(new Request(`${s.url}/p`), { signal: stop.signal });
        await res.body!.cancel();
        stop.abort();
        await vi.waitFor(() => expect(s.requests[0]!.writableFinished).toBe(false), 4_000);
    });

    it('builds the client before the clock starts, once per session', async () => {
        const calls: string[] = [];
        class SlowStart extends ImpitHttpClient {
            override async sendRequest(...args: Parameters<ImpitHttpClient['sendRequest']>) {
                const warmUp = args[1]?.signal?.aborted === true;
                calls.push(warmUp ? 'warm-up' : 'request');
                if (warmUp) await new Promise((r) => setTimeout(r, 200));
                return super.sendRequest(...args);
            }
        }
        const s = await site({ '/p': html('p') });
        const client = new ManualRedirectHttpClient(new SlowStart());
        const session = new Session();
        const started = performance.now();
        const send = async () => {
            const res = await client.sendRequest(new Request(`${s.url}/p`), { session });
            return { m: fetchMetrics(res)!, elapsed: performance.now() - started, body: await res.text() };
        };
        const [first] = await Promise.all([send(), send()]);
        await send();
        expect(calls).toEqual(['warm-up', 'request', 'request', 'request']);
        expect(s.requests).toHaveLength(3);
        expect(first.m.ttfbMs).toBeLessThanOrEqual(first.elapsed - 200 + 5);
    });

    it('never sends the warm-up through another client', async () => {
        const sendRequest = vi.fn(async () => new Response('<p>', { headers: { 'content-type': 'text/html' } }));
        await new ManualRedirectHttpClient({ sendRequest }).sendRequest(new Request('https://e.test/'));
        expect(sendRequest).toHaveBeenCalledTimes(1);
    });
});
