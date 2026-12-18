import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureRoute {
    status?: number;
    /** A `null` value omits the header (e.g. `'content-type': null` sends no Content-Type). */
    headers?: Record<string, string | null>;
    body?: string | Buffer;
    delayMs?: number;
    /** Send the headers and `body`, then keep the response open without ever ending it. */
    neverEnd?: boolean;
}

export interface FixtureSite {
    /** Base URL without a trailing slash, e.g. `http://127.0.0.1:43123`. */
    url: string;
    requests: {
        path: string;
        headers: Record<string, string | string[] | undefined>;
        /** `res.writableFinished` when the response closed: `false` means the body was not fully sent. */
        writableFinished?: boolean;
        /** Date.now() when the request arrived. */
        at?: number;
    }[];
    close(): Promise<void>;
}

/**
 * Start a local HTTP server serving the given routes (keyed by path including query string).
 * Unknown paths get a 404 text/html response. Every request is recorded in `requests`.
 */
export function startFixtureSite(
    routes: Record<string, FixtureRoute | ((req: IncomingMessage) => FixtureRoute)>,
    /** Loopback address to listen on, e.g. `127.0.0.2` for a second host. */
    host = '127.0.0.1',
): Promise<FixtureSite> {
    const requests: FixtureSite['requests'] = [];
    const server = createServer((req, res) => {
        const path = req.url ?? '/';
        const record: FixtureSite['requests'][number] = { path, headers: { ...req.headers }, at: Date.now() };
        requests.push(record);
        res.on('close', () => {
            record.writableFinished = res.writableFinished;
        });
        const entry = routes[path];
        const route: FixtureRoute = entry
            ? typeof entry === 'function'
                ? entry(req)
                : entry
            : { status: 404, body: '<html><body>Not found</body></html>' };
        const send = () => {
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries({ 'content-type': 'text/html; charset=utf-8', ...route.headers })) {
                if (value !== null) headers[name] = value;
            }
            res.writeHead(route.status ?? 200, headers);
            if (route.neverEnd) res.write(route.body ?? '');
            else res.end(route.body ?? '');
        };
        if (route.delayMs) setTimeout(send, route.delayMs);
        else send();
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                url: `http://${host}:${port}`,
                requests,
                close: () =>
                    new Promise<void>((done, fail) => {
                        server.closeAllConnections();
                        server.close((err) => (err ? fail(err) : done()));
                    }),
            });
        });
    });
}
