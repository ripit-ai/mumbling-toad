import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface DeadHost {
    /** Base URL without a trailing slash. */
    url: string;
    close(): Promise<void>;
}

/**
 * A host that never answers: every connection is dropped at once, so requests to it fail quickly. Use this
 * rather than an unused port, which some systems (WSL2) leave hanging instead of refusing.
 */
export function startDeadHost(): Promise<DeadHost> {
    const server = createServer((socket) => socket.destroy());
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                url: `http://127.0.0.1:${port}`,
                close: () => new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done()))),
            });
        });
    });
}
