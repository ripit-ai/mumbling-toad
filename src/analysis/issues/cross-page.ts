/**
 * Producers of analysis-scope issues: checks that compare pages or follow edges, so they read the whole
 * session instead of one page. Each reads in batches of BATCH_SIZE rows, yielding between them, and
 * returns its hits; the issues analysis writes them.
 */
import type { SQLInputValue } from 'node:sqlite';
import type { Store } from '../../storage/store.js';
import { yieldToEventLoop } from '../transaction.js';
import { normalizeText } from './pixel-width.js';
import type { AnalysisHit } from './types.js';

/** Rows read per batch before yielding to the event loop. */
const BATCH_SIZE = 5000;

type Row = Record<string, SQLInputValue>;

function maxSeq(store: Store, sessionId: number): number {
    return (store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM pages WHERE session_id = ?').get(sessionId) as { m: number }).m;
}

/**
 * Read `sql` (which takes session id, seq lower bound exclusive, upper bound inclusive) over the
 * session's seq range in BATCH_SIZE-page windows, yielding between them. Seqs are contiguous 1..N.
 */
async function forEachSeqBatch(store: Store, sessionId: number, sql: string, onRow: (r: Row) => void): Promise<void> {
    const stmt = store.db.prepare(sql);
    const max = maxSeq(store, sessionId);
    for (let after = 0; after < max; after += BATCH_SIZE) {
        for (const r of stmt.all(sessionId, after, after + BATCH_SIZE) as Row[]) onRow(r);
        await yieldToEventLoop();
    }
}

/** The compared field of each duplicate issue. */
const DUPLICATE_FIELDS = [
    ['title-duplicate', 'title'],
    ['description-duplicate', 'meta_description'],
    ['h1-duplicate', 'h1'],
    ['h2-duplicate', 'h2'],
] as const;

/**
 * Title, description, H1 and H2 duplicates among indexable OK pages: pages are grouped by the
 * normalized field (empty and NULL values skipped), and every page of a group of two or more is hit
 * with `N pages`.
 */
export async function duplicateHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const groups = DUPLICATE_FIELDS.map(() => new Map<string, number[]>());
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT url_id, title, meta_description, h1, h2 FROM pages
         WHERE session_id = ? AND seq > ? AND seq <= ? AND fetch_status = 'ok' AND is_indexable = 1 ORDER BY seq`,
        (r) => {
            DUPLICATE_FIELDS.forEach(([, column], i) => {
                const value = r[column];
                if (typeof value !== 'string') return;
                const key = normalizeText(value);
                if (key === '') return;
                const ids = groups[i]!.get(key);
                if (ids) ids.push(r['url_id'] as number);
                else groups[i]!.set(key, [r['url_id'] as number]);
            });
        },
    );
    const hits: AnalysisHit[] = [];
    DUPLICATE_FIELDS.forEach(([issueId], i) => {
        for (const ids of groups[i]!.values()) {
            if (ids.length < 2) continue;
            for (const urlId of ids) hits.push({ urlId, issueId, detail: `${ids.length} pages` });
        }
    });
    return hits;
}

/**
 * Crawled pages with internal hyperlinks to broken (4xx/5xx) or redirecting (3xx) URLs, with the count
 * of distinct such targets.
 */
export async function linkHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT s.url_id,
                COUNT(DISTINCT CASE WHEN t.status_code >= 400 THEN l.to_url_id END) AS broken,
                COUNT(DISTINCT CASE WHEN t.status_code BETWEEN 300 AND 399 THEN l.to_url_id END) AS redirecting
         FROM pages s
         JOIN links l ON l.session_id = s.session_id AND l.from_url_id = s.url_id
         JOIN pages t ON t.session_id = l.session_id AND t.url_id = l.to_url_id
         WHERE s.session_id = ? AND s.seq > ? AND s.seq <= ? AND l.type = 'hyperlink' AND l.is_internal = 1
         GROUP BY s.url_id
         HAVING broken > 0 OR redirecting > 0
         ORDER BY s.seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            const broken = r['broken'] as number;
            const redirecting = r['redirecting'] as number;
            if (broken > 0) hits.push({ urlId, issueId: 'links-to-broken', detail: `${broken} broken targets` });
            if (redirecting > 0) hits.push({ urlId, issueId: 'links-to-redirect', detail: `${redirecting} redirecting targets` });
        },
    );
    return hits;
}

/**
 * Redirect issues on each chain's start URL (from `redirect_chains`, so run after the redirect chains
 * analysis): chains of more than one hop, loops, and non-loop chains whose final URL has a page row
 * that is not indexable (a final URL with no row is skipped).
 */
export async function redirectHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    const read = store.db.prepare(
        `SELECT c.start_url_id, c.hops, c.is_loop, f.is_indexable AS final_indexable, fu.url AS final_url
         FROM redirect_chains c
         LEFT JOIN pages f ON f.session_id = c.session_id AND f.url_id = c.final_url_id
         LEFT JOIN urls fu ON fu.session_id = c.session_id AND fu.id = c.final_url_id
         WHERE c.session_id = ? AND c.start_url_id > ?
         ORDER BY c.start_url_id
         LIMIT ?`,
    );
    for (let after = 0; ; ) {
        const rows = read.all(sessionId, after, BATCH_SIZE) as Row[];
        for (const r of rows) {
            const urlId = r['start_url_id'] as number;
            const hops = r['hops'] as number;
            if (r['is_loop'] === 1) {
                hits.push({ urlId, issueId: 'response-redirect-loop', detail: null });
                continue;
            }
            if (hops > 1) hits.push({ urlId, issueId: 'response-redirect-chain', detail: `${hops} hops` });
            if (r['final_indexable'] === 0) {
                hits.push({ urlId, issueId: 'response-redirect-non-indexable', detail: r['final_url'] as string });
            }
        }
        if (rows.length < BATCH_SIZE) break;
        after = rows.at(-1)!['start_url_id'] as number;
        await yieldToEventLoop();
    }
    return hits;
}
