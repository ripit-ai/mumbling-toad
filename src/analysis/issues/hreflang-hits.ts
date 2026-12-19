import type { SQLInputValue } from 'node:sqlite';
import type { Store } from '../../storage/store.js';
import { yieldToEventLoop } from '../transaction.js';
import { countOf, type AnalysisHit } from './types.js';

/** Source pages read per batch before yielding to the event loop. */
const BATCH_SIZE = 1000;

/** The first canonical of `alias` to another URL (as the canonical checks read it). */
const firstCanonical = (alias: string) =>
    `(SELECT c.to_url_id FROM links c
      WHERE c.session_id = ${alias}.session_id AND c.from_url_id = ${alias}.url_id AND c.type = 'canonical' AND c.to_url_id != c.from_url_id
      ORDER BY c.position, c.rowid LIMIT 1)`;

/**
 * Per OK source page, how many of its crawled alternates (self-references aside) fall in each bucket. The plan
 * is pinned like linkHits': INDEXED BY reads just the batch's seq range, CROSS JOIN keeps the order, and the
 * links_hreflang / links_canonical partial indexes (migration 11) serve the alternates, the return-link check
 * and the first canonical without reading any page's hyperlinks.
 */
export const HREFLANG_SQL = `SELECT s.url_id,
        COUNT(DISTINCT CASE WHEN t.fetch_status != 'ok' THEN t.url_id END) AS not_ok,
        COUNT(DISTINCT CASE WHEN t.fetch_status = 'ok' AND NOT EXISTS (
            SELECT 1 FROM links r WHERE r.session_id = s.session_id AND r.from_url_id = t.url_id
              AND r.to_url_id = s.url_id AND r.type = 'hreflang') THEN t.url_id END) AS no_return,
        COUNT(DISTINCT CASE WHEN t.fetch_status = 'ok' AND t.is_indexable = 0 THEN t.url_id END) AS noindex,
        COUNT(DISTINCT CASE WHEN t.fetch_status = 'ok' AND (${firstCanonical('t')} != t.url_id) IS 1 THEN t.url_id END) AS canonicalised
     FROM pages s INDEXED BY pages_session_seq
     CROSS JOIN links h ON h.session_id = s.session_id AND h.from_url_id = s.url_id AND h.type = 'hreflang' AND h.to_url_id != s.url_id
     CROSS JOIN pages t ON t.session_id = s.session_id AND t.url_id = h.to_url_id
     WHERE s.session_id = ? AND s.seq > ? AND s.seq <= ? AND s.fetch_status = 'ok'
     GROUP BY s.url_id
     ORDER BY s.seq`;

const BUCKETS = [
    ['not_ok', 'hreflang-target-not-ok'],
    ['no_return', 'hreflang-missing-return'],
    ['noindex', 'hreflang-target-noindex'],
    ['canonicalised', 'hreflang-target-canonicalised'],
] as const;

/**
 * Hreflang target issues on each OK source page, about its alternates that were crawled (uncrawled targets
 * aren't judged): not a 2xx HTML page; a 2xx page with no hreflang back to the source; not indexable;
 * canonicalised to another URL. The detail counts the alternates.
 */
export async function hreflangHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    const stmt = store.db.prepare(HREFLANG_SQL);
    const { m: max } = store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM pages WHERE session_id = ?').get(sessionId) as { m: number };
    for (let after = 0; after < max; after += BATCH_SIZE) {
        for (const r of stmt.all(sessionId, after, after + BATCH_SIZE) as Record<string, SQLInputValue>[]) {
            for (const [column, issueId] of BUCKETS) {
                const n = r[column] as number;
                if (n > 0) hits.push({ urlId: r['url_id'] as number, issueId, detail: countOf(n, 'alternate') });
            }
        }
        await yieldToEventLoop();
    }
    return hits;
}
