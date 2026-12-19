import type { Analysis } from './index.js';
import { THRESHOLDS } from './issues/thresholds.js';
import { analysisTransaction, yieldToEventLoop } from './transaction.js';

/** Page rows read per batch (by seq range) before yielding to the event loop. */
const PAGE_BATCH = 5000;
/** Link rows read per batch (by rowid) before yielding to the event loop. */
const EDGE_BATCH = 50000;
/** Progress when the pages and edges are read; the iterations fill the rest up to the write. */
const READ_DONE = 30;
const ITERATIONS_DONE = 90;

/**
 * Reads a batch of the session's followed internal hyperlinks (session id, rowid lower bound exclusive,
 * limit). NOT INDEXED forces a rowid range scan: without ANALYZE statistics SQLite would otherwise search
 * links_session_from and sort every remaining session edge in a temp B-tree on each batch (quadratic).
 */
export const EDGE_SQL = `SELECT rowid AS id, from_url_id, to_url_id FROM links NOT INDEXED
     WHERE session_id = ? AND rowid > ? AND type = 'hyperlink' AND is_internal = 1 AND nofollow = 0
     ORDER BY rowid LIMIT ?`;

/** Append `value` at `length` to a growable Int32Array, returning the (possibly reallocated) array. */
function push(arr: Int32Array<ArrayBuffer>, length: number, value: number): Int32Array<ArrayBuffer> {
    let out = arr;
    if (length === arr.length) {
        out = new Int32Array(arr.length * 2);
        out.set(arr);
    }
    out[length] = value;
    return out;
}

/**
 * Sets `link_score` on every page of the session: an iterative PageRank over internal, followed
 * hyperlinks between distinct pages of the session (damping and iterations from THRESHOLDS, the rank of pages
 * without outlinks spread uniformly), scaled 0–100 on a log scale with the top page at 100. The edge
 * list is held in memory as typed arrays (about 8 bytes per edge).
 */
export const linkScore: Analysis = {
    id: 'link-score',
    label: 'Link score',
    async run({ store, sessionId, progress }) {
        const { db } = store;
        // A list crawl follows no links: there is no link graph to rank.
        if (store.sessions.get(sessionId)?.mode === 'list') {
            analysisTransaction(store, sessionId, () => {
                db.prepare('UPDATE pages SET link_score = NULL WHERE session_id = ?').run(sessionId);
            });
            progress(100);
            return;
        }
        // url_id -> node index; urlIds[index] -> url_id.
        const index = new Map<number, number>();
        const urlIds: number[] = [];
        const maxSeq = (db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM pages WHERE session_id = ?').get(sessionId) as {
            m: number;
        }).m;
        const readPages = db.prepare('SELECT url_id FROM pages WHERE session_id = ? AND seq > ? AND seq <= ? ORDER BY seq');
        // Seqs are contiguous 1..N, so seq ranges are index seeks of PAGE_BATCH page rows each.
        for (let after = 0; after < maxSeq; after += PAGE_BATCH) {
            for (const r of readPages.all(sessionId, after, after + PAGE_BATCH) as { url_id: number }[]) {
                index.set(r.url_id, urlIds.length);
                urlIds.push(r.url_id);
            }
            await yieldToEventLoop();
        }
        const n = urlIds.length;
        if (n === 0) {
            progress(100);
            return;
        }

        let from = new Int32Array(1024);
        let to = new Int32Array(1024);
        let edges = 0;
        const readEdges = db.prepare(EDGE_SQL);
        for (let after = 0; ; ) {
            const rows = readEdges.all(sessionId, after, EDGE_BATCH) as { id: number; from_url_id: number; to_url_id: number }[];
            for (const r of rows) {
                const f = index.get(r.from_url_id);
                const t = index.get(r.to_url_id);
                // Self links are skipped: a page linking only to itself would otherwise keep its rank.
                if (f === undefined || t === undefined || f === t) continue;
                from = push(from, edges, f);
                to = push(to, edges, t);
                edges++;
            }
            if (rows.length < EDGE_BATCH) break;
            after = rows.at(-1)!.id;
            await yieldToEventLoop();
        }
        progress(READ_DONE);

        const outDegree = new Int32Array(n);
        for (let e = 0; e < edges; e++) outDegree[from[e]!]!++;
        const d = THRESHOLDS.linkScoreDamping;
        const iterations = THRESHOLDS.linkScoreIterations;
        let rank = new Float64Array(n).fill(1 / n);
        let next = new Float64Array(n);
        for (let it = 0; it < iterations; it++) {
            let dangling = 0;
            for (let i = 0; i < n; i++) if (outDegree[i] === 0) dangling += rank[i]!;
            next.fill((1 - d) / n + (d * dangling) / n);
            for (let e = 0; e < edges; e++) {
                const f = from[e]!;
                next[to[e]!]! += (d * rank[f]!) / outDegree[f]!;
            }
            [rank, next] = [next, rank];
            progress(READ_DONE + ((it + 1) / iterations) * (ITERATIONS_DONE - READ_DONE));
            await yieldToEventLoop();
        }

        let max = 0;
        for (let i = 0; i < n; i++) max = Math.max(max, rank[i]!);
        const top = Math.log1p(max * n);
        analysisTransaction(store, sessionId, () => {
            const write = db.prepare('UPDATE pages SET link_score = ? WHERE session_id = ? AND url_id = ?');
            for (let i = 0; i < n; i++) write.run(Math.round((100 * Math.log1p(rank[i]! * n)) / top), sessionId, urlIds[i]!);
        });
        progress(100);
    },
};
