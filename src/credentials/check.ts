/** One request before a crawl, so refused credentials stop it instead of becoming a crawl of a login page. */
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import { resolveHttpUrl } from '../utils.js';
import { ManualRedirectHttpClient } from '../crawler/http-client.js';
import { CredentialHttpClient } from './http-client.js';
import type { Credentials } from './resolve.js';

const MAX_HOPS = 5;
/** How OpenSSL reports a server that refuses the handshake. */
const TLS_REFUSED = /^(?:EPROTO|ERR_SSL_.*)$/;

/**
 * Why a TLS server can't be trusted to be who it says (self-signed, expired, another name); null when it can, or
 * when it can't be reached. Nothing secret is sent.
 */
export function untrustedReason(credentials: Credentials, url: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string | null> {
    const { hostname, port } = new URL(url);
    const host = hostname.replace(/^\[|\]$/g, '');
    return new Promise((resolve) => {
        const socket = connect({
            host, port: Number(port) || 443, rejectUnauthorized: false, ...(isIP(host) ? {} : { servername: host }), ...credentials.certificateFor(url),
        }, () => {
            const error = socket.authorizationError as unknown as Error | string | null;
            finish(socket.authorized ? null : typeof error === 'string' ? error : ((error as NodeJS.ErrnoException | null)?.code ?? 'unknown reason'));
        });
        const finish = (reason: string | null) => {
            opts.signal?.removeEventListener('abort', onAbort);
            socket.destroy();
            resolve(reason);
        };
        const onAbort = () => finish(null);
        socket.setTimeout(opts.timeoutMs ?? 10_000, onAbort);
        socket.on('error', onAbort);
        if (opts.signal?.aborted) onAbort();
        else opts.signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** null when the site lets us in, or fails in a way the crawl itself records; else the message to show. */
export async function checkAccess(
    credentials: Credentials,
    url: string,
    opts: { userAgent: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<string | null> {
    const client = new ManualRedirectHttpClient(new CredentialHttpClient(credentials), { userAgent: opts.userAgent });
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let at = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
        const host = new URL(at).host.replace(/:\d+$/, '');
        let response: Response;
        try {
            response = await client.sendRequest(new Request(at), { signal, ignoreTlsErrors: true });
        } catch (err) {
            const { code, message } = err as NodeJS.ErrnoException;
            if (!credentials.certificateFor(at)) return null;
            if (TLS_REFUSED.test(code ?? '')) return `${host} did not accept the client certificate (${code}: ${message.split('\n', 1)[0]})`;
            // Some servers just hang up on a certificate they don't accept.
            if (code === 'ECONNRESET') return `${host} closed the connection: it may not accept the client certificate`;
            return null;
        }
        await response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) return `${host} answered ${response.status}: check the credentials`;
        const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
        const target = location === null ? null : resolveHttpUrl(location, at);
        if (target === null) return null;
        if (/(?:^|\.)cloudflareaccess\.com$/.test(new URL(target).hostname)) {
            return `Cloudflare Access sent ${host} to its login page: check the service token, and that the Access policy's action is Service Auth`;
        }
        if (!credentials.covers(target)) return null;
        at = target;
    }
    return null;
}
