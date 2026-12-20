import { readFileSync } from 'node:fs';
import { Agent } from 'node:https';
import type { AddressInfo } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureSite, testCert, type FixtureRoute, type FixtureSite } from '../test-support/fixture-site.js';
import { httpsFetch } from './https-fetch.js';

const certificate = { cert: readFileSync(testCert('client.pem')), key: readFileSync(testCert('client.key')) };
const agent = new Agent({ keepAlive: true });
const text = 'héllo '.repeat(500);
const routes: Record<string, FixtureRoute> = {
    '/plain': { body: text },
    '/gzip': { body: gzipSync(text), headers: { 'content-encoding': 'gzip' } },
    '/br': { body: brotliCompressSync(text), headers: { 'content-encoding': 'br' } },
    '/deflate': { body: deflateSync(text), headers: { 'content-encoding': 'deflate' } },
    '/moved': { status: 301, headers: { location: '/plain' } },
    '/missing': { status: 404, body: 'gone' },
    '/empty': { status: 204 },
    '/endless': { body: 'start', neverEnd: true },
};

describe('httpsFetch', () => {
    let open: FixtureSite;
    let locked: FixtureSite;
    beforeAll(async () => {
        open = await startFixtureSite(routes, '127.0.0.1', {});
        locked = await startFixtureSite(routes, '127.0.0.1', { requireCert: true });
    });
    afterAll(async () => {
        agent.destroy();
        await Promise.all([open.close(), locked.close()]);
    });

    it.each(['/plain', '/gzip', '/br', '/deflate', '/moved', '/missing', '/empty'])('answers %s as impit does', async (path) => {
        const mine = await httpsFetch(new Request(open.url + path), { certificate, agent });
        const theirs = await new ImpitHttpClient({ ignoreTlsErrors: true }).sendRequest(new Request(open.url + path, { redirect: 'manual' }));
        const seen = async (r: Response) => ({
            status: r.status, type: r.headers.get('content-type'), location: r.headers.get('location'), url: r.url, body: await r.text(),
        });
        expect(await seen(mine)).toEqual(await seen(theirs));
    });

    it('gets in where a certificate is required, and keeps every Set-Cookie', async () => {
        const site = await startFixtureSite({ '/': () => ({ headers: { 'set-cookie': ['a=1', 'b=2'] as unknown as string } }) }, '127.0.0.1', { requireCert: true });
        try {
            const r = await httpsFetch(new Request(`${site.url}/`), { certificate, agent });
            expect(r.status).toBe(200);
            expect(r.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
        } finally {
            await site.close();
        }
    });

    it('drops empty headers, as impit does, and sends browser-like defaults', async () => {
        locked.requests.length = 0;
        await (await httpsFetch(new Request(`${locked.url}/plain`, { headers: { 'sec-ch-ua': '', 'user-agent': 'bot' } }), { certificate, agent })).text();
        const { headers } = locked.requests[0]!;
        expect(headers).not.toHaveProperty('sec-ch-ua');
        expect(headers).toMatchObject({ 'user-agent': 'bot', 'accept-encoding': 'gzip, deflate, br' });
        expect(headers['accept']).toContain('text/html');
    });

    it('stops when aborted, before and during the body', async () => {
        await expect(httpsFetch(new Request(`${locked.url}/plain`), { certificate, agent, signal: AbortSignal.abort() })).rejects.toThrow();
        const stop = new AbortController();
        const r = await httpsFetch(new Request(`${locked.url}/endless`), { certificate, agent, signal: stop.signal });
        const body = r.text();
        stop.abort();
        await expect(body).rejects.toThrow();
    });

    it.each([['999 Odd', /status/i], ['600 Odd', /status/i], ['200 O\u0001K', null]])('survives the status line %j', async (line, error) => {
        const server = createTlsServer({ cert: readFileSync(testCert('server.pem')), key: readFileSync(testCert('server.key')) }, (socket) => {
            socket.on('error', () => {});
            socket.end(`HTTP/1.1 ${line}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi`);
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        try {
            const asked = httpsFetch(new Request(`https://127.0.0.1:${(server.address() as AddressInfo).port}/`), { certificate, agent });
            if (error) await expect(asked).rejects.toThrow(error);
            else expect(await (await asked).text()).toBe('hi');
        } finally {
            server.close();
        }
    });
});
