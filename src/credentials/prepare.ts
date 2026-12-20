/** Credentials for one crawl, resolved and accepted by the site. Runs before a session is created or changed. */
import { UsageError } from '../sessions/launch.js';
import { checkAccess, untrustedReason } from './check.js';
import { resolveCredentials, type Credentials } from './resolve.js';
import { parseAuthSetting, type AuthSetting } from './spec.js';

export async function prepareCredentials(input: {
    auth: AuthSetting | null;
    startUrl: string;
    /** The URLs of a list crawl, which has no one site: only the hosts the credentials name receive them. */
    listUrls?: Iterable<string>;
    userAgent: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    /**
     * Called before anything is sent, with which credentials go where and from which variables: a config file or
     * database from someone else could name any variable, and any host.
     */
    onDescribe?: (line: string) => void;
}): Promise<Credentials | null> {
    const { startUrl, listUrls, userAgent, env, signal, onDescribe } = input;
    if (!input.auth) return null;
    // Stored sessions aren't checked when read. Paths in them are absolute already.
    const auth = parseAuthSetting(input.auth, '/');
    const credentials = resolveCredentials(auth, listUrls ? null : startUrl, env);
    for (const line of credentials.description) onDescribe?.(line);
    const url = listUrls ? firstCovered(listUrls, credentials) : startUrl;
    if (url === null) {
        credentials.warnings.push('No listed URL is on a host the credentials name, so no listed page receives them');
        return credentials;
    }
    if (/^https:/i.test(url)) {
        const reason = await untrustedReason(credentials, url, signal ? { signal } : {});
        if (reason !== null) {
            credentials.warnings.push(`${new URL(url).hostname}'s certificate isn't trusted (${reason}), so someone in between could read the credentials. ` +
                'If it comes from your own authority, name that authority\u2019s certificate in NODE_EXTRA_CA_CERTS');
        }
    }
    const refusal = await checkAccess(credentials, url, { userAgent, ...(signal ? { signal } : {}) });
    if (refusal !== null) throw new UsageError(refusal);
    return credentials;
}

function firstCovered(urls: Iterable<string>, credentials: Credentials): string | null {
    for (const url of urls) if (credentials.covers(url)) return url;
    return null;
}
