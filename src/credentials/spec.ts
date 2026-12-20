/**
 * The credentials format: an `auth` value in the settings, or a file of its own. Values may hold `${NAME}`
 * references to environment variables. Nothing here reads a variable, and no message repeats a value.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { UsageError } from '../sessions/launch.js';

export type ClientCertificate = { cert: string; key: string; passphrase?: string } | { pfx: string; passphrase?: string };

export interface AuthSpec {
    /** More hosts that receive the credentials, besides the start URL's. */
    hosts?: string[];
    headers?: Record<string, string>;
    basicAuth?: { username: string; password: string };
    clientCertificate?: ClientCertificate;
}

/** What settings and sessions hold: the credentials' references, or the path of a credentials file. */
export type AuthSetting = AuthSpec | { file: string };

export const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** Only a reference, after at most a scheme word: `${TOKEN}`, `Bearer ${TOKEN}`. */
const PURE_REFERENCE = /^(?:(?:Basic|Bearer|Token) )?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i;
const HIDDEN = '(hidden)';
const MAX_HEADERS = 20;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Set by the crawler itself, or would break the request. */
const REFUSED_HEADERS = new Set(['host', 'user-agent', 'content-length', 'connection', 'transfer-encoding']);
const SECRET_NAME = /auth|cookie|token|secret|key|password|session|bypass/i;

const fail = (message: string): never => {
    throw new UsageError(message);
};

const hasReference = (value: string): boolean => value.search(REFERENCE) !== -1;

/** What a header can carry: printable Latin-1 (and tabs), so no line breaks. */
export const isHeaderText = (value: string): boolean => /^[\t\x20-\x7e\xa0-\xff]+$/.test(value);

function object(value: unknown, what: string): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(`${what} must be an object`);
    return value as Record<string, unknown>;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Checks the shape of an `auth` setting. Relative paths are taken from `baseDir`. */
export function parseAuthSetting(value: unknown, baseDir: string): AuthSetting {
    const v = object(value, 'credentials');
    if (!Object.hasOwn(v, 'file')) return parseSpec(v, baseDir);
    if (Object.keys(v).length > 1) fail('"file" can\'t be combined with other credentials');
    if (!isText(v['file'])) return fail('"file" must be a path');
    return { file: resolve(baseDir, v['file']) };
}

/** The credentials in a file. It can't point to another file. Errors start with the path. */
export function readAuthFile(path: string): AuthSpec {
    if (!existsSync(path)) return fail(`${path}: file not found`);
    let text: string;
    try {
        text = readFileSync(path, 'utf8').replace(/^\ufeff/, '');
    } catch (err) {
        return fail(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        // The parser's own message quotes the text around the mistake, which may be a secret.
        return fail(`${path}: not valid JSON`);
    }
    try {
        return parseSpec(object(parsed, 'credentials'), dirname(path));
    } catch (err) {
        if (err instanceof UsageError) return fail(`${path}: ${err.message}`);
        throw err;
    }
}

function parseSpec(v: Record<string, unknown>, baseDir: string): AuthSpec {
    const spec: AuthSpec = {};
    for (const [key, value] of Object.entries(v)) {
        if (key === 'hosts') spec.hosts = parseHosts(value);
        else if (key === 'headers') spec.headers = parseHeaders(value);
        else if (key === 'basicAuth') spec.basicAuth = parseBasicAuth(value);
        else if (key === 'clientCertificate') spec.clientCertificate = parseCertificate(value, baseDir);
        else fail(`unknown key "${key}" in credentials (known: hosts, headers, basicAuth, clientCertificate)`);
    }
    if (spec.basicAuth && Object.keys(spec.headers ?? {}).some((name) => name.toLowerCase() === 'authorization')) {
        fail('"basicAuth" and an Authorization header can\'t be used together');
    }
    return spec;
}

function parseHosts(value: unknown): string[] {
    if (!Array.isArray(value) || !value.every(isText)) return fail('"hosts" must be a list of host names');
    for (const host of value) hostOrigin(host);
    return value;
}

/** The origin a `hosts` entry stands for: https unless it says `http://`. */
export function hostOrigin(host: string): string {
    const explicit = /^https?:\/\//i.test(host);
    let url: URL | null = null;
    try {
        url = new URL(explicit ? host : `https://${host}`);
    } catch {
        // Reported below.
    }
    // A password written into a host must not be repeated.
    if (url && (url.username || url.password)) return fail('a credentials host can\'t contain a user name or password');
    if (!url || url.pathname !== '/' || url.search || url.hash || !url.hostname || url.hostname.includes('*') || (!explicit && host.includes('/'))) {
        return fail(`"${host}" is not a host name, such as api.example.com or http://localhost:8080`);
    }
    return url.origin;
}

function parseHeaders(value: unknown): Record<string, string> {
    const headers = object(value, '"headers"');
    const names = Object.keys(headers);
    if (names.length > MAX_HEADERS) fail(`"headers" can have at most ${MAX_HEADERS} entries`);
    const seen = new Set<string>();
    for (const name of names) {
        if (!HEADER_NAME.test(name)) fail(`header name "${name}" is not valid`);
        const lower = name.toLowerCase();
        if (REFUSED_HEADERS.has(lower)) fail(`header "${name}" can't be set in credentials`);
        if (seen.has(lower)) fail(`header "${name}" is there twice`);
        seen.add(lower);
        const text = headers[name];
        if (!isText(text) || !isHeaderText(text)) fail(`header "${name}" must be one line of plain text`);
    }
    return headers as Record<string, string>;
}

function parseBasicAuth(value: unknown): { username: string; password: string } {
    const v = object(value, '"basicAuth"');
    const { username, password } = v;
    const known = Object.keys(v).every((k) => k === 'username' || k === 'password');
    if (!known || !isText(username) || typeof password !== 'string' || password === '') return fail('"basicAuth" needs a "username" and a "password"');
    if (username.includes(':')) return fail('"basicAuth" user names can\'t contain a colon');
    return { username, password };
}

function parseCertificate(value: unknown, baseDir: string): ClientCertificate {
    const v = object(value, '"clientCertificate"');
    const names = Object.keys(v).filter((k) => k !== 'passphrase').sort().join();
    const { cert, key, pfx, passphrase } = v;
    if (passphrase !== undefined && typeof passphrase !== 'string') return fail('"clientCertificate" passphrase must be text');
    const secret = passphrase === undefined ? {} : { passphrase };
    if (names === 'cert,key' && isText(cert) && isText(key)) return { cert: resolve(baseDir, cert), key: resolve(baseDir, key), ...secret };
    if (names === 'pfx' && isText(pfx)) return { pfx: resolve(baseDir, pfx), ...secret };
    return fail('"clientCertificate" needs the paths "cert" and "key", or "pfx"');
}

/** The fields that look secret and hold a value instead of a reference, e.g. `header Authorization`. */
export function directSecrets(spec: AuthSpec): string[] {
    const out = Object.entries(spec.headers ?? {})
        .filter(([name, value]) => SECRET_NAME.test(name) && !hasReference(value))
        .map(([name]) => `header ${name}`);
    if (spec.basicAuth && !hasReference(spec.basicAuth.password)) out.push('basicAuth password');
    if (spec.clientCertificate?.passphrase && !hasReference(spec.clientCertificate.passphrase)) out.push('clientCertificate passphrase');
    return out;
}

/** For exports, which are made to be shared: anything that isn't purely a reference is hidden. */
export function hideDirectValues(auth: AuthSetting): AuthSetting {
    if ('file' in auth) return auth;
    const hide = (value: string) => (PURE_REFERENCE.test(value) ? value : HIDDEN);
    const out: AuthSpec = { ...auth };
    if (auth.headers) out.headers = Object.fromEntries(Object.entries(auth.headers).map(([name, value]) => [name, hide(value)]));
    if (auth.basicAuth) out.basicAuth = { ...auth.basicAuth, password: hide(auth.basicAuth.password) };
    if (auth.clientCertificate?.passphrase) out.clientCertificate = { ...auth.clientCertificate, passphrase: hide(auth.clientCertificate.passphrase) };
    return out;
}

/** What Options shows: the file's name, or the kinds of credentials. */
export function authLabel(auth: AuthSetting | null): string {
    if (!auth) return 'None';
    if ('file' in auth) return basename(auth.file);
    const headers = Object.keys(auth.headers ?? {}).length;
    const parts = [
        ...(headers > 0 ? [`${headers} header${headers === 1 ? '' : 's'}`] : []),
        ...(auth.basicAuth ? ['basic auth'] : []),
        ...(auth.clientCertificate ? ['client certificate'] : []),
    ];
    return parts.join(', ') || 'None';
}
