/** The crawl's HTTP client when it has credentials. Every request and redirect hop is decided on its own URL. */
import { Agent } from 'node:https';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { httpsFetch } from './https-fetch.js';
import type { Credentials } from './resolve.js';

type FetchOptions = Parameters<ImpitHttpClient['fetch']>[1];

/** The request's cookies, then those of `extra` whose names it doesn't have: the server may have renewed one. */
export function mergeCookies(existing: string | null | undefined, extra: string): string {
    const pairs = (text: string) => text.split(/; */).filter(Boolean);
    const name = (pair: string) => pair.split('=', 1)[0]!.trim();
    const current = pairs(existing ?? '');
    const names = new Set(current.map(name));
    return [...current, ...pairs(extra).filter((pair) => !names.has(name(pair)))].join('; ');
}

/**
 * Overrides the low-level call, which crawlee makes once per hop after applying the cookie jar, so headers added
 * here never carry over to a redirect's target.
 */
export class CredentialHttpClient extends ImpitHttpClient {
    private readonly agent = new Agent({ keepAlive: true });

    constructor(private readonly credentials: Credentials) {
        super();
    }

    protected override fetch(request: Request, options?: FetchOptions): Promise<Response> {
        const extra = this.credentials.headersFor(request.url);
        let outgoing = request;
        if (extra) {
            const headers = new Headers(request.headers);
            for (const [name, value] of Object.entries(extra)) {
                headers.set(name, name === 'cookie' ? mergeCookies(headers.get('cookie'), value) : value);
            }
            outgoing = new Request(request, { headers });
        }
        const certificate = this.credentials.certificateFor(request.url);
        if (!certificate) return super.fetch(outgoing, options);
        return httpsFetch(outgoing, { certificate, agent: this.agent, ...(options?.signal ? { signal: options.signal } : {}) });
    }
}
