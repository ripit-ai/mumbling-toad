/** Credentials for one crawl, resolved and accepted by the site. Runs before a session is created or changed. */
import { UsageError } from '../sessions/launch.js';
import { checkAccess } from './check.js';
import { resolveCredentials, type Credentials } from './resolve.js';
import type { AuthSetting } from './spec.js';

export async function prepareCredentials(input: {
    auth: AuthSetting | null;
    startUrl: string;
    /** The URLs of a list crawl, which has no one site: only the hosts the credentials name receive them. */
    listUrls?: Iterable<string>;
    userAgent: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}): Promise<Credentials | null> {
    const { auth, startUrl, listUrls, userAgent, env, signal } = input;
    if (!auth) return null;
    const credentials = resolveCredentials(auth, listUrls ? null : startUrl, env);
    const url = listUrls ? firstCovered(listUrls, credentials) : startUrl;
    if (url === null) {
        credentials.warnings.push('No listed URL is on a host the credentials name, so no listed page receives them');
        return credentials;
    }
    const refusal = await checkAccess(credentials, url, { userAgent, ...(signal ? { signal } : {}) });
    if (refusal !== null) throw new UsageError(refusal);
    return credentials;
}

function firstCovered(urls: Iterable<string>, credentials: Credentials): string | null {
    for (const url of urls) if (credentials.covers(url)) return url;
    return null;
}
