import { describe, expect, it } from 'vitest';
import { decideResponse } from './handle-response.js';
import { ORIGINAL_CONTENT_TYPE_HEADER } from './http-client.js';

const decide = (status: number, headers: Record<string, string> = {}, retryCount = 0, url = 'https://e.com/a/b') =>
    decideResponse({ status, headers: new Headers(headers), url, retryCount, maxRetries: 2 });

describe('decideResponse', () => {
    it('resolves a relative Location against the request URL', () => {
        expect(decide(301, { location: '/x' })).toEqual({ kind: 'redirect', status: 301, target: 'https://e.com/x' });
    });

    it('resolves a protocol-relative Location', () => {
        expect(decide(302, { location: '//cdn.e.com/y' })).toEqual({
            kind: 'redirect', status: 302, target: 'https://cdn.e.com/y',
        });
    });

    it('drops the fragment of the target', () => {
        expect(decide(307, { location: 'https://e.com/z#top' })).toMatchObject({ target: 'https://e.com/z' });
    });

    it('gives target null with an error for an empty or missing Location', () => {
        const invalid = { kind: 'redirect', status: 301, target: null, error: 'invalid Location header' };
        expect(decide(301, { location: '' })).toEqual(invalid);
        expect(decide(301)).toEqual(invalid);
    });

    it('gives target null with an error for a malformed Location', () => {
        expect(decide(308, { location: 'http://[bad' })).toEqual({
            kind: 'redirect', status: 308, target: null, error: 'invalid Location header',
        });
    });

    it('rejects a non-http(s) Location (javascript:, mailto:, ftp:, data:)', () => {
        for (const location of ['javascript:alert(1)', 'mailto:a@e.com', 'ftp://e.com/x', 'data:text/html,hi', 'file:///etc/passwd']) {
            expect(decide(302, { location }), location).toEqual({
                kind: 'redirect', status: 302, target: null, error: 'invalid Location header',
            });
        }
    });

    it('strips credentials from the target', () => {
        expect(decide(301, { location: 'http://u:p@e.com/x' })).toMatchObject({ target: 'http://e.com/x' });
        expect(decide(301, { location: 'https://user@e.com/y' })).toMatchObject({ target: 'https://e.com/y' });
    });

    it('treats a missing or empty content type as HTML', () => {
        expect(decide(200)).toEqual({ kind: 'html', status: 200 });
        expect(decide(200, { 'content-type': '' })).toEqual({ kind: 'html', status: 200 });
    });

    it('retries a 429, waiting Retry-After capped at 60 s', () => {
        expect(decide(429, { 'retry-after': '120' })).toEqual({ kind: 'retry', waitMs: 60_000 });
        expect(decide(429, { 'retry-after': '3' })).toEqual({ kind: 'retry', waitMs: 3_000 });
    });

    it('waits 10 s on a 429 without a usable Retry-After', () => {
        expect(decide(429)).toEqual({ kind: 'retry', waitMs: 10_000 });
        expect(decide(429, { 'retry-after': 'soon' })).toEqual({ kind: 'retry', waitMs: 10_000 });
    });

    it('records a 429 as an error row once retries are used up', () => {
        expect(decide(429, { 'retry-after': '120' }, 2)).toEqual({ kind: 'error-row', status: 429 });
    });

    it('retries a 5xx immediately, then records an error row', () => {
        expect(decide(503)).toEqual({ kind: 'retry', waitMs: 0 });
        expect(decide(500, {}, 2)).toEqual({ kind: 'error-row', status: 500 });
    });

    it('reports a non-HTML original content type (from the shim header), 4xx included', () => {
        expect(decide(404, { 'content-type': 'text/html', [ORIGINAL_CONTENT_TYPE_HEADER]: 'application/pdf' })).toEqual({
            kind: 'non-html', status: 404, contentType: 'application/pdf',
        });
    });

    it('treats HTML and XHTML as html, 4xx included', () => {
        expect(decide(200, { 'content-type': 'text/html; charset=utf-8' })).toEqual({ kind: 'html', status: 200 });
        expect(decide(404, { 'content-type': 'application/xhtml+xml' })).toEqual({ kind: 'html', status: 404 });
        expect(decide(403, { 'content-type': 'text/html' })).toEqual({ kind: 'html', status: 403 });
    });
});
