/** The analysis-scope content issues: exact duplicates (shared content hash) and near duplicates (MinHash LSH). */
import { blobToSignature, SIGNATURE_SIZE } from '../../crawler/minhash.js';
import type { Store } from '../../storage/store.js';
import { findNearDuplicates } from '../near-duplicates.js';
import { yieldToEventLoop } from '../transaction.js';
import { THRESHOLDS } from './thresholds.js';
import { countOf, type AnalysisHit } from './types.js';

/** Rows read between yields to the event loop. */
const BATCH = 5000;
const CANDIDATES = "session_id = ? AND fetch_status = 'ok' AND is_indexable = 1";

/** Indexable OK pages whose content hash is shared with another: `N pages` (the group size). */
export async function exactDuplicateHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const rows = store.db.prepare(
        `SELECT p.url_id, g.n FROM pages p
         JOIN (SELECT content_hash, COUNT(*) AS n FROM pages WHERE ${CANDIDATES} AND content_hash IS NOT NULL
               GROUP BY content_hash HAVING COUNT(*) > 1) g ON g.content_hash = p.content_hash
         WHERE p.${CANDIDATES.replaceAll(' AND ', ' AND p.')} ORDER BY p.seq`,
    ).iterate(sessionId, sessionId);
    const hits: AnalysisHit[] = [];
    let i = 0;
    for (const r of rows as Iterable<{ url_id: number; n: number }>) {
        hits.push({ urlId: r.url_id, issueId: 'content-exact-duplicate', detail: countOf(r.n, 'page') });
        if (++i % BATCH === 0) await yieldToEventLoop();
    }
    return hits;
}

/** Indexable OK pages with a near duplicate: `similar to N pages (up to 97%)`. */
export async function nearDuplicateHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const where = `${CANDIDATES} AND content_minhash IS NOT NULL`;
    const { n } = store.db.prepare(`SELECT COUNT(*) AS n FROM pages WHERE ${where}`).get(sessionId) as { n: number };
    if (n < 2) return [];
    const sigs = new Uint32Array(n * SIGNATURE_SIZE);
    const hashIds = new Int32Array(n);
    const urlIds = new Int32Array(n);
    // dense_rank numbers the content hashes, so pages with equal hashes (exact duplicates) share an id.
    const rows = store.db.prepare(
        `SELECT url_id, content_minhash, dense_rank() OVER (ORDER BY content_hash) AS g FROM pages WHERE ${where} ORDER BY seq`,
    ).iterate(sessionId);
    let i = 0;
    for (const r of rows as Iterable<{ url_id: number; content_minhash: Uint8Array; g: number }>) {
        if (i >= n) break;
        sigs.set(blobToSignature(r.content_minhash), i * SIGNATURE_SIZE);
        hashIds[i] = r.g;
        urlIds[i] = r.url_id;
        if (++i % BATCH === 0) await yieldToEventLoop();
    }
    const { members, best } = findNearDuplicates(sigs.subarray(0, i * SIGNATURE_SIZE), hashIds, THRESHOLDS.nearDuplicateSimilarity);
    const hits: AnalysisHit[] = [];
    for (let k = 0; k < i; k++) {
        if (members[k]! === 0) continue;
        hits.push({
            urlId: urlIds[k]!,
            issueId: 'content-near-duplicate',
            detail: `similar to ${countOf(members[k]!, 'page')} (up to ${Math.floor(best[k]! * 100)}%)`,
        });
    }
    return hits;
}
