/**
 * One request over Node's https with a client certificate, which impit can't present. It answers as impit does
 * where the crawler relies on it: redirects returned, bodies decoded, broken server certificates accepted.
 */
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest, type Agent } from 'node:https';
import { pipeline, Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { ResponseWithUrl } from '../crawler/http-client.js';
import type { LoadedCertificate } from './resolve.js';

const DEFAULT_HEADERS = {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'accept-language': 'en-US,en;q=0.9',
    'accept-encoding': 'gzip, deflate, br',
};
const DECODERS: Record<string, () => Transform> = { gzip: createGunzip, 'x-gzip': createGunzip, br: createBrotliDecompress, deflate: createInflate };
/** What a Response accepts as its status text. */
const STATUS_TEXT = /^[\t\x20-\x7e\x80-\xff]*$/;
const NO_BODY = new Set([204, 205, 304]);

export function httpsFetch(request: Request, opts: { certificate: LoadedCertificate; agent: Agent; signal?: AbortSignal }): Promise<Response> {
    const headers: Record<string, string> = { ...DEFAULT_HEADERS };
    request.headers.forEach((value, name) => {
        // An empty value means "don't send this header", as with impit.
        if (value === '') delete headers[name];
        else headers[name] = value;
    });
    return new Promise((resolve, reject) => {
        const req = httpsRequest(request.url, {
            method: request.method, headers, agent: opts.agent, rejectUnauthorized: false, ...opts.certificate,
            ...(opts.signal ? { signal: opts.signal } : {}),
        }, (res) => {
            // A throw here would be nobody's: it would end the whole app.
            try {
                resolve(toResponse(res, request));
            } catch (err) {
                res.destroy();
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
        req.on('error', reject);
        req.end();
    });
}

function toResponse(res: IncomingMessage, request: Request): Response {
    const headers = new Headers();
    for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
    const status = res.statusCode ?? 0;
    let body: ReadableStream<Uint8Array> | null = null;
    if (request.method === 'HEAD' || NO_BODY.has(status)) {
        res.resume();
    } else {
        const decoder = DECODERS[(headers.get('content-encoding') ?? '').trim().toLowerCase()]?.();
        // Errors reach whoever reads the body; pipeline only needs somewhere to report them.
        const source: Readable = decoder ? pipeline(res, decoder, () => {}) : res;
        body = Readable.toWeb(source) as ReadableStream<Uint8Array>;
    }
    return new ResponseWithUrl(body, { status, statusText: STATUS_TEXT.test(res.statusMessage ?? '') ? res.statusMessage! : '', headers, url: request.url });
}
