/**
 * HTTP client wrapper for the CheerioCrawler (spec 5.6).
 *
 * Page requests are re-issued with `redirect: 'manual'`, so 3xx responses reach the request handler with
 * their status, `Location` and `Set-Cookie` intact. Responses crawlee would throw on or download for
 * nothing (3xx, 429, 5xx, non-HTML) are replaced by an empty `text/html` response with the same status and
 * headers; the original content type travels in {@link ORIGINAL_CONTENT_TYPE_HEADER}.
 *
 * robots.txt fetches made by crawlee itself are passed through untouched (redirects followed, body kept),
 * apart from the forced user-agent: RobotsTxtFile needs the real text/plain body and follows redirects.
 */

import { ImpitHttpClient } from '@crawlee/impit-client';
import type { BasicCrawlerOptions } from 'crawlee';

// `@crawlee/types` is not a direct dependency; take the interfaces from the crawler options instead.
export type IHttpClient = NonNullable<BasicCrawlerOptions['httpClient']>;
type SendRequestOptions = Parameters<IHttpClient['sendRequest']>[1];

export const ORIGINAL_CONTENT_TYPE_HEADER = 'x-mumbling-toad-content-type';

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
}

export class ManualRedirectHttpClient implements IHttpClient {
    private readonly inner: IHttpClient;
    private readonly userAgent: string | undefined;

    constructor(inner?: IHttpClient, opts: ManualRedirectHttpClientOptions = {}) {
        this.inner = inner ?? new ImpitHttpClient();
        this.userAgent = opts.userAgent;
    }

    async sendRequest(request: Request, options?: SendRequestOptions): Promise<Response> {
        const passThrough = isRobotsTxtFetch(request, options);
        const headers = new Headers(request.headers);
        if (this.userAgent) {
            headers.set('user-agent', this.userAgent);
            // impit's Chrome profiles add client hints naming Chrome, which contradict a bot user-agent.
            // An empty value makes impit drop its default header (it sends nothing, not an empty header).
            for (const hint of CLIENT_HINT_HEADERS) headers.set(hint, '');
        }
        const init: RequestInit & { duplex?: 'half' } = { headers, duplex: 'half' };
        if (!passThrough) init.redirect = 'manual';
        const response = await this.inner.sendRequest(new Request(request, init), options);
        if (passThrough) return response;

        const contentType = response.headers.get('content-type') ?? '';
        if (!needsShim(response.status, contentType)) {
            if (contentType.trim() !== '') return response;
            // No content type counts as HTML, but crawlee would reject it: label it text/html, keep the body,
            // and record the original (empty) type.
            const labeled = new Headers(response.headers);
            labeled.set(ORIGINAL_CONTENT_TYPE_HEADER, contentType);
            labeled.set('content-type', 'text/html');
            return new ResponseWithUrl(response.body, {
                status: response.status,
                statusText: response.statusText,
                headers: labeled,
                url: response.url,
            });
        }

        await response.body?.cancel().catch(() => {});
        const shimHeaders = new Headers(response.headers);
        // content-length is kept on purpose: it is the size the server declared for the skipped body.
        if (contentType !== 'text/html') shimHeaders.set(ORIGINAL_CONTENT_TYPE_HEADER, contentType);
        shimHeaders.set('content-type', 'text/html');
        return new ResponseWithUrl(NULL_BODY_STATUSES.has(response.status) ? null : '', {
            status: response.status,
            statusText: response.statusText,
            headers: shimHeaders,
            url: response.url,
        });
    }
}
