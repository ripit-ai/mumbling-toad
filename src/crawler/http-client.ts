/**
 * HTTP client wrapper for the CheerioCrawler (spec 5.6).
 *
 * Page requests are re-issued with `redirect: 'manual'`, so 3xx responses reach the request handler with
 * their status, `Location` and `Set-Cookie` intact. Responses crawlee would throw on or download for
 * nothing (3xx, 429, 5xx, non-HTML) are replaced by an empty `text/html` response with the same status and
 * headers; the original content type travels in {@link ORIGINAL_CONTENT_TYPE_HEADER}.
 *
 * robots.txt fetches made by crawlee itself keep their real text/plain body (RobotsTxtFile needs it) and
 * get the forced user-agent. Their redirects are followed here, at most {@link MAX_ROBOTS_REDIRECTS} hops
 * and only where `allowRedirect` agrees (the crawl scope), so robots.txt never takes the crawler off scope.
 */

import { createGunzip } from 'node:zlib';
import { ImpitHttpClient } from '@crawlee/impit-client';
import type { BasicCrawlerOptions } from 'crawlee';
import { resolveHttpUrl } from '../utils.js';

// `@crawlee/types` is not a direct dependency; take the interfaces from the crawler options instead.
export type IHttpClient = NonNullable<BasicCrawlerOptions['httpClient']>;
type SendRequestOptions = Parameters<IHttpClient['sendRequest']>[1];

export const ORIGINAL_CONTENT_TYPE_HEADER = 'x-mumbling-toad-content-type';

/** Most redirect hops a robots.txt fetch follows; one more is answered as "no robots.txt" (a 404). */
export const MAX_ROBOTS_REDIRECTS = 5;

/**
 * True for `text/html` and `application/xhtml+xml`, ignoring case and parameters. A missing or empty
 * content type also counts as HTML (the crawler's long-standing default).
 */
export function isHtmlType(contentType: string): boolean {
    const type = contentType.split(';')[0]!.trim().toLowerCase();
    return type === '' || type === 'text/html' || type === 'application/xhtml+xml';
}

/** Responses the shim replaces: redirects, 429, 5xx and anything that isn't HTML. */
export function needsShim(status: number, contentType: string): boolean {
    return (status >= 300 && status < 400) || status === 429 || status >= 500 || !isHtmlType(contentType);
}

/** The content type the server sent: the shim header if present, else `content-type`, else ''. */
export function originalContentType(response: Response): string {
    return response.headers.get(ORIGINAL_CONTENT_TYPE_HEADER) ?? response.headers.get('content-type') ?? '';
}

/** Statuses a `Response` may not be constructed with a body for (304 is a redirect-range status we shim). */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** A `Response` that keeps the URL it was fetched from (a constructed `Response` has `url` ''). */
export class ResponseWithUrl extends Response {
    override readonly url: string;
    constructor(body: BodyInit | null, init: ResponseInit & { url: string }) {
        super(body, init);
        this.url = init.url;
    }
}

/** How long a page request took and how much HTML it returned. */
export interface FetchMetrics {
    /** Request sent to response headers, in ms. */
    ttfbMs: number;
    /** Request sent to the end of the body, in ms; the same as `ttfbMs` until a body is read to its end. */
    totalMs: number;
    /** Uncompressed bytes of HTML read so far; null when the body was skipped (redirects, non-HTML, 429, 5xx). */
    htmlBytes: number | null;
}

const METRICS = new WeakMap<Response, FetchMetrics>();

/** The metrics of a response returned by {@link ManualRedirectHttpClient} (not of a robots.txt fetch). */
export function fetchMetrics(response: Response): FetchMetrics | undefined {
    return METRICS.get(response);
}

/** crawlee's own robots.txt fetch (`RobotsTxtFile.find`): no cookie jar, path `/robots.txt`, no query. */
function isRobotsTxtFetch(request: Request, options: SendRequestOptions): boolean {
    if (options?.cookieJar) return false;
    const url = new URL(request.url);
    return url.pathname === '/robots.txt' && url.search === '';
}

/** The user-agent client hints impit's Chrome impersonation profiles send. */
const CLIENT_HINT_HEADERS = ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'];

export interface ManualRedirectHttpClientOptions {
    /** Sent as `user-agent` on every request, robots.txt included, overriding any other value. */
    userAgent?: string;
    /**
     * Whether a robots.txt redirect to this (http(s), credential-free) URL is followed. Default: only to the
     * hostname the robots.txt request was for. The engine passes its crawl scope.
     */
    allowRedirect?: (url: string) => boolean;
}

export class ManualRedirectHttpClient implements IHttpClient {
    private readonly inner: IHttpClient;
    private readonly userAgent: string | undefined;
    private readonly allowRedirect: ((url: string) => boolean) | undefined;
    /** Sessions whose client is built, or being built (see warmUp). Keyed by this client when there is none. */
    private readonly warmUps = new WeakMap<object, Promise<void>>();

    constructor(inner?: IHttpClient, opts: ManualRedirectHttpClientOptions = {}) {
        this.inner = inner ?? new ImpitHttpClient();
        this.userAgent = opts.userAgent;
        this.allowRedirect = opts.allowRedirect;
    }

    async sendRequest(request: Request, options?: SendRequestOptions): Promise<Response> {
        const robots = isRobotsTxtFetch(request, options);
        const headers = new Headers(request.headers);
        if (this.userAgent) {
            headers.set('user-agent', this.userAgent);
            // impit's Chrome profiles add client hints naming Chrome, which contradict a bot user-agent.
            // An empty value makes impit drop its default header (it sends nothing, not an empty header).
            for (const hint of CLIENT_HINT_HEADERS) headers.set(hint, '');
        }
        const init: RequestInit & { duplex?: 'half' } = { headers, duplex: 'half', redirect: 'manual' };
        if (robots) return this.fetchRobotsTxt(request, init, options);
        await this.warmUp(request.url, options);
        const started = performance.now();
        const elapsed = () => Math.round(performance.now() - started);
        const response = await this.inner.sendRequest(new Request(request, init), options);
        const ttfbMs = elapsed();
        const metrics: FetchMetrics = { ttfbMs, totalMs: ttfbMs, htmlBytes: null };

        const contentType = response.headers.get('content-type') ?? '';
        const responseHeaders = new Headers(response.headers);
        let body: BodyInit | null;
        if (needsShim(response.status, contentType)) {
            await response.body?.cancel().catch(() => {});
            // content-length is kept on purpose: it is the size the server declared for the skipped body.
            if (contentType !== 'text/html') responseHeaders.set(ORIGINAL_CONTENT_TYPE_HEADER, contentType);
            responseHeaders.set('content-type', 'text/html');
            body = NULL_BODY_STATUSES.has(response.status) ? null : '';
        } else {
            if (contentType.trim() === '') {
                // No content type counts as HTML, but crawlee would reject it: label it text/html, keep the body,
                // and record the original (empty) type.
                responseHeaders.set(ORIGINAL_CONTENT_TYPE_HEADER, contentType);
                responseHeaders.set('content-type', 'text/html');
            }
            metrics.htmlBytes = 0;
            const count = new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                    metrics.htmlBytes! += chunk.byteLength;
                    controller.enqueue(chunk);
                },
                flush() {
                    metrics.totalMs = elapsed();
                },
            });
            body = NULL_BODY_STATUSES.has(response.status) ? null : (response.body?.pipeThrough(count) ?? null);
        }
        const measured = new ResponseWithUrl(body, {
            status: response.status,
            statusText: response.statusText,
            headers: responseHeaders,
            url: response.url,
        });
        METRICS.set(measured, metrics);
        return measured;
    }

    /**
     * Build impit's client for this session before its first request is timed: that takes tens of milliseconds
     * (up to a second on a busy machine), which would look like a slow server. An aborted send builds the client
     * and stops there. Other clients are left alone, as they might ignore the signal and send a request.
     */
    private warmUp(url: string, options?: SendRequestOptions): Promise<void> {
        if (!(this.inner instanceof ImpitHttpClient)) return Promise.resolve();
        const key = options?.session ?? this;
        let pending = this.warmUps.get(key);
        if (!pending) {
            pending = this.inner.sendRequest(new Request(url), { ...options, signal: AbortSignal.abort() }).then(
                () => {},
                () => {},
            );
            this.warmUps.set(key, pending);
        }
        return pending;
    }

    /**
     * Fetch robots.txt, following redirects one hop at a time: each target must be http(s) and allowed by
     * `allowRedirect`. A refused hop, or one past MAX_ROBOTS_REDIRECTS, is answered as a 404 (crawlee then
     * treats robots.txt as missing and allows everything).
     */
    private async fetchRobotsTxt(request: Request, init: RequestInit, options?: SendRequestOptions): Promise<Response> {
        const originHost = new URL(request.url).hostname;
        const allow = this.allowRedirect ?? ((url: string) => new URL(url).hostname === originHost);
        const hop = await followScopedRedirects(this.inner, request.url, { ...init, method: request.method }, allow, options);
        if (hop.refused === null) return hop.response;
        return new ResponseWithUrl('', { status: 404, statusText: 'Not Found', url: hop.url });
    }
}

/**
 * Send `url`, following redirects one hop at a time: each target must be http(s) and pass `allow`, at most
 * MAX_ROBOTS_REDIRECTS hops. `refused` is the target not followed (or the Location when it is unusable),
 * with `response` the 3xx that named it (body cancelled); null when the last response is not a redirect.
 */
async function followScopedRedirects(
    client: IHttpClient,
    startUrl: string,
    init: RequestInit,
    allow: (url: string) => boolean,
    options?: SendRequestOptions,
): Promise<{ response: Response; url: string; refused: string | null }> {
    let url = startUrl;
    for (let hop = 0; ; hop++) {
        const response = await client.sendRequest(new Request(url, init), options);
        const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
        if (location === null) return { response, url, refused: null };
        await response.body?.cancel().catch(() => {});
        const target = resolveHttpUrl(location, url);
        if (hop >= MAX_ROBOTS_REDIRECTS || target === null || !allow(target)) return { response, url, refused: target ?? location };
        url = target;
    }
}

/** What fetchCapped read. */
export interface CappedFetch {
    /** The URL of the last response (after followed redirects). */
    finalUrl: string;
    /** null when no response arrived. */
    status: number | null;
    contentType: string;
    /** The body as text (decompressed when gzipped), at most `maxBytes` bytes of it. */
    body: string;
    /** Bytes of body read, decompressed. */
    sizeBytes: number;
    /** The body was longer than `maxBytes` (decompressed): the rest was not read. */
    overLimit: boolean;
    /** Why nothing usable was read (network error, redirect out of scope); null otherwise. */
    error: string | null;
}

/** Read a byte stream into one buffer, stopping once more than `max` bytes have arrived. */
async function readCapped(
    stream: ReadableStream<Uint8Array> | null,
    max: number,
    signal?: AbortSignal,
): Promise<{ buf: Buffer; over: boolean }> {
    if (!stream) return { buf: Buffer.alloc(0), over: false };
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = stream.getReader();
    // Cancelling the stream makes a pending read settle, whatever the client does with the signal.
    const onAbort = () => void reader.cancel(signal?.reason).catch(() => {});
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
        signal?.throwIfAborted();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(value));
            size += value.byteLength;
            if (size > max) {
                await reader.cancel().catch(() => {});
                break;
            }
        }
        signal?.throwIfAborted();
    } finally {
        signal?.removeEventListener('abort', onAbort);
        reader.releaseLock();
    }
    const buf = Buffer.concat(chunks);
    return size > max ? { buf: buf.subarray(0, max), over: true } : { buf, over: false };
}

/** Gunzip at most `max` bytes of output (a truncated or corrupt stream keeps what it decoded). */
function gunzipCapped(input: Buffer, max: number): Promise<{ buf: Buffer; over: boolean }> {
    return new Promise((resolve) => {
        const gunzip = createGunzip();
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        const finish = (over: boolean) => {
            if (settled) return;
            settled = true;
            gunzip.destroy();
            resolve({ buf: Buffer.concat(chunks).subarray(0, max), over });
        };
        gunzip.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
            size += chunk.length;
            if (size > max) finish(true);
        });
        gunzip.on('end', () => finish(false));
        gunzip.on('error', () => finish(false));
        gunzip.end(input);
    });
}

/**
 * Fetch a resource the crawl reads itself (an XML sitemap): redirects followed hop by hop where `allow`
 * agrees, at most `maxBytes` of body read (decompressed when it is gzip, by its magic bytes), the request
 * abandoned after `timeoutMs` or when `signal` aborts (body included). Never throws: failures come back in `error`.
 */
export async function fetchCapped(
    client: IHttpClient,
    url: string,
    opts: { allow: (url: string) => boolean; userAgent?: string; maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<CappedFetch> {
    const headers = new Headers();
    if (opts.userAgent) {
        headers.set('user-agent', opts.userAgent);
        for (const hint of CLIENT_HINT_HEADERS) headers.set(hint, '');
    }
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    // crawlee's clients take the signal from the send options; a RequestInit signal is overridden.
    const init: RequestInit = { headers, redirect: 'manual' };
    try {
        const { response, url: finalUrl, refused } = await followScopedRedirects(client, url, init, opts.allow, { signal });
        const contentType = response.headers.get('content-type') ?? '';
        if (refused !== null) {
            return { finalUrl, status: response.status, contentType, body: '', sizeBytes: 0, overLimit: false, error: `redirect out of scope: ${refused}` };
        }
        let { buf, over } = await readCapped(response.body, opts.maxBytes, signal);
        if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
            const unzipped = await gunzipCapped(buf, opts.maxBytes);
            buf = unzipped.buf;
            over = over || unzipped.over;
        }
        return { finalUrl, status: response.status, contentType, body: buf.toString('utf8'), sizeBytes: buf.length, overLimit: over, error: null };
    } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        return { finalUrl: url, status: null, contentType: '', body: '', sizeBytes: 0, overLimit: false, error };
    }
}
