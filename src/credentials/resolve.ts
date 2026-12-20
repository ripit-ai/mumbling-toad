/** Credentials ready to use: references filled in, files read, and the one rule for who receives them. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createSecureContext } from 'node:tls';
import { normalizeHost, wwwTwin } from '../crawler/scope.js';
import { UsageError } from '../sessions/launch.js';
import { directSecrets, hostOrigin, isHeaderText, readAuthFile, REFERENCE, type AuthSetting, type AuthSpec, type ClientCertificate } from './spec.js';

export interface LoadedCertificate {
    cert?: Buffer;
    key?: Buffer;
    pfx?: Buffer;
    passphrase?: string;
}

/** The URL's origin, with the host spelled one way (`Example.com.` is `example.com`); null when it doesn't parse. */
function originOf(url: string): string | null {
    try {
        const u = new URL(url);
        return `${u.protocol}//${hostForUrl(u)}${u.port ? `:${u.port}` : ''}`;
    } catch {
        return null;
    }
}

const hostForUrl = (u: URL): string => (u.hostname.startsWith('[') ? u.hostname : normalizeHost(u.hostname));

/**
 * Who receives the credentials: the start URL's origin and its www twin, and the `hosts` entries. A start URL on
 * plain http's default port also covers https, where such sites usually redirect.
 */
function coveredOrigins(startUrl: string | null, hosts: readonly string[]): Set<string> {
    const origins = new Set<string>();
    if (startUrl !== null) {
        const u = new URL(startUrl);
        const host = hostForUrl(u);
        const port = u.port ? `:${u.port}` : '';
        // An IP address has no www twin.
        const names = /^[\d.]+$|^\[/.test(host) ? [host] : [host, wwwTwin(host)];
        for (const name of names) origins.add(`${u.protocol}//${name}${port}`);
        if (u.protocol === 'http:' && !port) for (const name of names) origins.add(`https://${name}`);
    }
    for (const host of hosts) origins.add(originOf(hostOrigin(host))!);
    return origins;
}

/** Every decision to send a credential is made here. */
export class Credentials {
    constructor(
        private readonly origins: ReadonlySet<string>,
        private readonly headers: Readonly<Record<string, string>>,
        private readonly certificate: LoadedCertificate | null,
        /** Whether hosts were named, so the credentials don't depend on a start URL. */
        readonly hasHosts: boolean,
        /** For the log: what goes where, and from which variable. */
        readonly description: string[],
        readonly warnings: string[],
    ) {}

    covers(url: string): boolean {
        const origin = originOf(url);
        return origin !== null && this.origins.has(origin);
    }

    /** The headers to add to a request for `url`, names in lower case; null when it gets none. */
    headersFor(url: string): Record<string, string> | null {
        return Object.keys(this.headers).length > 0 && this.covers(url) ? { ...this.headers } : null;
    }

    certificateFor(url: string): LoadedCertificate | null {
        return this.certificate && /^https:/i.test(url) && this.covers(url) ? this.certificate : null;
    }

    certificateOrigins(): { origin: string; certificate: LoadedCertificate }[] {
        const { certificate } = this;
        if (!certificate) return [];
        return [...this.origins].filter((o) => o.startsWith('https:')).map((origin) => ({ origin, certificate }));
    }
}

/** `startUrl` is null for a list crawl, which has no one site. Throws a UsageError that repeats no secret. */
export function resolveCredentials(auth: AuthSetting, startUrl: string | null, env: NodeJS.ProcessEnv = process.env): Credentials {
    const spec: AuthSpec = 'file' in auth ? readAuthFile(auth.file) : auth;
    const hosts = spec.hosts ?? [];
    if (startUrl === null && hosts.length === 0) throw new UsageError('A list crawl needs "hosts" in its credentials');

    const parts: string[] = [];
    const describe = (label: string, ...values: (string | undefined)[]) => {
        const names = values.flatMap((v) => [...(v ?? '').matchAll(REFERENCE)].map((m) => m[1]!));
        parts.push(names.length > 0 ? `${label} (from ${[...new Set(names)].join(', ')})` : label);
    };

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(spec.headers ?? {})) {
        headers[name.toLowerCase()] = fillIn(value, env, (text) => isHeaderText(text) ? null : `can't be sent in header ${name}`);
        describe(name, value);
    }
    if (spec.basicAuth) {
        const { username, password } = spec.basicAuth;
        headers['authorization'] = `Basic ${Buffer.from(`${fillIn(username, env)}:${fillIn(password, env)}`, 'utf8').toString('base64')}`;
        describe('basic auth', username, password);
    }
    let certificate: LoadedCertificate | null = null;
    if (spec.clientCertificate) {
        certificate = loadCertificate(spec.clientCertificate, env);
        describe('client certificate', spec.clientCertificate.passphrase);
    }

    const origins = coveredOrigins(startUrl, hosts);
    return new Credentials(origins, headers, certificate, hosts.length > 0,
        parts.length > 0 ? [`Credentials for ${[...origins].join(', ')}: ${parts.join(', ')}`] : [],
        warningsFor(auth, spec));
}

function warningsFor(auth: AuthSetting, spec: AuthSpec): string[] {
    if ('file' in auth) {
        const shared = process.platform !== 'win32' && (statSync(auth.file).mode & 0o044) !== 0;
        return shared ? [`${auth.file} can be read by other users: run chmod 600 on it`] : [];
    }
    const direct = directSecrets(spec);
    if (direct.length === 0) return [];
    return [`Secrets written directly in the settings are stored in the crawl database (${direct.join(', ')}). ` +
        'To avoid that, use an environment variable as ${NAME}, or a credentials file with --auth <file>'];
}

/** `text` with its references replaced. `problem` says why a filled-in value can't be used. */
function fillIn(text: string, env: NodeJS.ProcessEnv, problem: (value: string) => string | null = () => null): string {
    return text.replace(REFERENCE, (_match, name: string) => {
        // Reading a secret from a file often leaves a line break at its end.
        const value = (env[name] ?? '').replace(/[\r\n]+$/, '');
        if (value === '') throw new UsageError(`Environment variable ${name} is not set (used in the credentials)`);
        // eslint-disable-next-line no-control-regex
        const why = /[\u0000-\u0008\u000a-\u001f\u007f]/.test(value) ? 'contains a line break or control character' : problem(value);
        if (why) throw new UsageError(`Environment variable ${name} ${why}`);
        return value;
    });
}

function loadCertificate(spec: ClientCertificate, env: NodeJS.ProcessEnv): LoadedCertificate {
    const read = (path: string): Buffer => {
        if (!existsSync(path)) throw new UsageError(`${path}: file not found`);
        try {
            return readFileSync(path);
        } catch (err) {
            throw new UsageError(`${path}: ${err instanceof Error ? err.message : String(err)}`);
        }
    };
    const loaded: LoadedCertificate = {
        ...('pfx' in spec ? { pfx: read(spec.pfx) } : { cert: read(spec.cert), key: read(spec.key) }),
        ...(spec.passphrase ? { passphrase: fillIn(spec.passphrase, env) } : {}),
    };
    try {
        createSecureContext(loaded);
    } catch (err) {
        const name = 'pfx' in spec ? spec.pfx : spec.cert;
        throw new UsageError(`${name}: can't use this client certificate; check its key and passphrase (${err instanceof Error ? err.message : String(err)})`);
    }
    return loaded;
}
