import type { SessionRecord } from '../storage/sessions.js';
import type { Store } from '../storage/store.js';
import { canonicalizeUrl, normalizeUrl } from '../utils.js';

/** A first request of a crawl. */
export interface SeedRequest {
    url: string;
    uniqueKey: string;
    crawlDepth: number;
    userData: Record<string, unknown>;
}

/**
 * The requests a crawl starts from, in batches: a spider session's start URL (the start of its redirect
 * chain), or every URL of a list session's list at depth 0, each the start of a list chain (its redirects
 * followed wherever they go). Used by a new crawl and by a restart.
 */
export function* seedBatches(store: Store, session: SessionRecord, batchSize = 1000): Generator<SeedRequest[]> {
    if (session.mode !== 'list') {
        const url = normalizeUrl(session.startUrl);
        yield [{ url, uniqueKey: canonicalizeUrl(url), crawlDepth: 0, userData: { startChain: true } }];
        return;
    }
    for (const urls of store.lists.iterate(session.id, batchSize)) {
        yield urls.map((url) => ({ url, uniqueKey: canonicalizeUrl(url), crawlDepth: 0, userData: { listChain: true } }));
    }
}

/** The hosts of a list session's URLs (its crawl scope's internal hosts). */
export function listHosts(store: Store, sessionId: number): Set<string> {
    const hosts = new Set<string>();
    for (const urls of store.lists.iterate(sessionId, 5000)) {
        for (const url of urls) hosts.add(new URL(url).hostname);
    }
    return hosts;
}
