/** The interface carries its settings from one crawl to the next; credentials stay with the site they were for. */
import { normalizeHost, wwwTwin } from '../crawler/scope.js';
import type { AuthSetting } from './spec.js';

/** The host a crawl's credentials belong to. */
export const siteOf = (startUrl: string): string => normalizeHost(new URL(startUrl).hostname);

/**
 * The credentials the next crawl may use. `boundTo` is the site they belong to, null until the first crawl. A list
 * has no one site, so it keeps them only when they name their own hosts.
 */
export function authForCrawl(input: {
    auth: AuthSetting | null;
    boundTo: string | null;
    startUrl: string;
    isList: boolean;
    hasHosts: boolean;
}): { auth: AuthSetting | null; dropped: boolean } {
    const { auth, boundTo, startUrl, isList, hasHosts } = input;
    if (!auth || boundTo === null) return { auth, dropped: false };
    const site = siteOf(startUrl);
    const keep = isList ? hasHosts : site === boundTo || site === wwwTwin(boundTo);
    return keep ? { auth, dropped: false } : { auth: null, dropped: true };
}
