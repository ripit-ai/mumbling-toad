import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureRoute {
    status?: number;
    headers?: Record<string, string>;
    body?: string;
    delayMs?: number;
}

export interface FixtureSite {
    /** Base URL without a trailing slash, e.g. `http://127.0.0.1:43123`. */
    url: string;
    requests: {
        path: string;
        headers: Record<string, string | string[] | undefined>;
        /** `res.writableFinished` when the response closed: `false` means the body was not fully sent. */
        writableFinished?: boolean;
    }[];
    close(): Promise<void>;
}

/**
 * Start a local HTTP server serving the given routes (keyed by path including query string).
 * Unknown paths get a 404 text/html response. Every request is recorded in `requests`.
 */
export function startFixtureSite(
    routes: Record<string, FixtureRoute | ((req: IncomingMessage) => FixtureRoute)>,
): Promise<FixtureSite> {
    const requests: FixtureSite['requests'] = [];
    const server = createServer((req, res) => {
        const path = req.url ?? '/';
        const record: FixtureSite['requests'][number] = { path, headers: { ...req.headers } };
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
            res.writeHead(route.status ?? 200, { 'content-type': 'text/html; charset=utf-8', ...route.headers });
            res.end(route.body ?? '');
        };
        if (route.delayMs) setTimeout(send, route.delayMs);
        else send();
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                url: `http://127.0.0.1:${port}`,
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
