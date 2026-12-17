import { ImpitHttpClient } from '@crawlee/impit-client';
import { ResponseWithUrl, type IHttpClient } from '../crawler/http-client.js';

type SendRequestOptions = Parameters<IHttpClient['sendRequest']>[1];

/**
 * Test-only HTTP client that lets a crawl use real-looking host names (`www.example.test`) against local
 * fixture sites, which `.test` names cannot otherwise reach. Each mapped host's requests go to its fixture
 * base URL with header `x-test-host: <original host>`; the response keeps the original URL. A request to
 * an unmapped host throws, so a test fails loudly if the crawler contacts a host it should not.
 */
export class HostMapClient implements IHttpClient {
    /** Every URL requested, as the crawler asked for it (original host), mapped or not. */
    readonly requested: string[] = [];
    private readonly inner: IHttpClient;

    constructor(
        private readonly map: Record<string, string>,
        inner?: IHttpClient,
    ) {
        this.inner = inner ?? new ImpitHttpClient();
    }

    /** Requested URLs on the given host. */
    requestsTo(host: string): string[] {
        return this.requested.filter((u) => new URL(u).hostname === host);
    }

    async sendRequest(request: Request, options?: SendRequestOptions): Promise<Response> {
        const original = new URL(request.url);
        this.requested.push(request.url);
        const base = this.map[original.hostname];
        if (!base) throw new Error(`HostMapClient: unmapped host ${original.hostname}`);
        const target = new URL(`${original.pathname}${original.search}`, base);
        const headers = new Headers(request.headers);
        headers.set('x-test-host', original.hostname);
        const response = await this.inner.sendRequest(
            new Request(target, { method: request.method, headers, redirect: request.redirect }),
            options,
        );
        return new ResponseWithUrl(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
            url: request.url,
        });
    }
}
