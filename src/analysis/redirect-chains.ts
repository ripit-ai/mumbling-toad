import type { SQLInputValue } from 'node:sqlite';
import type { Store } from '../storage/store.js';
import type { Analysis } from './index.js';
import { analysisTransaction, yieldToEventLoop } from './transaction.js';

/** Page rows read per batch (by seq range) before yielding to the event loop. */
const BATCH_SIZE = 5000;
/** Chains walked between yields. */
const WALK_BATCH = 5000;
/** Hop types that make a chain temporary. */
const TEMPORARY = new Set(['302', '303', '307', 'meta-refresh']);
/** Share of the progress bar spent reading rows; the rest is walking and writing. */
const READ_SHARE = 70;

export interface RedirectChain {
    startUrl: string;
    /** The page the chain ends on (crawled or not); null for a loop. */
    finalUrl: string | null;
    /** Redirects followed (hopUrls.length - 1). */
    hops: number;
    /** Every URL of the chain in order: start, each target, final (a loop ends on the URL it revisits). */
    hopUrls: string[];
    /** The final page's status; null for an uncrawled final URL or a loop. */
    finalStatusCode: number | null;
    isLoop: boolean;
    /** Any hop is a 302, 303, 307 or meta refresh. */
    hasTemporary: boolean;
}

interface Hop {
    target: number;
    type: string | null;
}

interface ChainIds {
    start: number;
    path: number[];
    final: number | null;
    finalStatus: number | null;
    isLoop: boolean;
    hasTemporary: boolean;
}

/**
 * Builds the session's redirect chains from its redirect rows (3xx with a target, and meta refresh): one
 * chain per start (a redirect row no row redirects to) followed to a non-redirect page, an uncrawled URL
 * or a revisit (a loop), then one loop chain per pure cycle, starting at its lowest seq. Replaces the
 * session's `redirect_chains` rows.
 */
export const redirectChains: Analysis = {
    id: 'redirect-chains',
    label: 'Redirect chains',
    async run({ store, sessionId, progress }) {
        const { db } = store;
        // url_id -> its redirect hop, in seq order (Map keeps insertion order).
        const hops = new Map<number, Hop>();
        const targets = new Set<number>();
        const maxSeq = (db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM pages WHERE session_id = ?').get(sessionId) as {
            m: number;
        }).m;
        const read = db.prepare(
            `SELECT url_id, redirect_url_id, redirect_type FROM pages
             WHERE session_id = ? AND seq > ? AND seq <= ? AND redirect_url_id IS NOT NULL ORDER BY seq`,
        );
        // Seqs are contiguous 1..N, so seq ranges are index seeks of BATCH_SIZE page rows each.
        for (let after = 0; after < maxSeq; after += BATCH_SIZE) {
            for (const r of read.all(sessionId, after, after + BATCH_SIZE) as Record<string, SQLInputValue>[]) {
                const target = r['redirect_url_id'] as number;
                hops.set(r['url_id'] as number, { target, type: r['redirect_type'] as string | null });
                targets.add(target);
            }
            progress((Math.min(after + BATCH_SIZE, maxSeq) / maxSeq) * READ_SHARE);
            await yieldToEventLoop();
        }

        const statusOf = db.prepare('SELECT status_code FROM pages WHERE session_id = ? AND url_id = ?');
        const finalStatus = (id: number) =>
            ((statusOf.get(sessionId, id) as { status_code: number | null } | undefined)?.status_code ?? null);
        const visited = new Set<number>();
        const walk = (start: number): ChainIds => {
            const path = [start];
            const seen = new Set([start]);
            let hasTemporary = false;
            let cur = start;
            for (;;) {
                const hop = hops.get(cur)!;
                visited.add(cur);
                if (hop.type !== null && TEMPORARY.has(hop.type)) hasTemporary = true;
                const next = hop.target;
                path.push(next);
                if (seen.has(next)) return { start, path, final: null, finalStatus: null, isLoop: true, hasTemporary };
                seen.add(next);
                if (!hops.has(next)) {
                    return { start, path, final: next, finalStatus: finalStatus(next), isLoop: false, hasTemporary };
                }
                cur = next;
            }
        };

        const chains: ChainIds[] = [];
        let walked = 0;
        const step = async () => {
            if (++walked % WALK_BATCH === 0) await yieldToEventLoop();
        };
        for (const id of hops.keys()) {
            if (targets.has(id)) continue;
            chains.push(walk(id));
            await step();
        }
        // What no start reached is a pure cycle (every row has one target, so an unreached row's
        // predecessors never end); seq order makes the first row seen of each cycle its lowest seq.
        for (const id of hops.keys()) {
            if (visited.has(id)) continue;
            chains.push(walk(id));
            await step();
        }
        progress(90);

        analysisTransaction(store, sessionId, () => {
            db.prepare('DELETE FROM redirect_chains WHERE session_id = ?').run(sessionId);
            const insert = db.prepare(
                `INSERT INTO redirect_chains (session_id, start_url_id, final_url_id, hops, hop_url_ids_json,
                    final_status_code, is_loop, has_temporary)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            );
            for (const c of chains) {
                insert.run(
                    sessionId, c.start, c.final, c.path.length - 1, JSON.stringify(c.path), c.finalStatus,
                    c.isLoop ? 1 : 0, c.hasTemporary ? 1 : 0,
                );
            }
        });
        progress(100);
    },
};

/**
 * The chain `url` belongs to: the chain starting at it, else one that passes through or ends on it
 * (lowest start id first). Undefined when the URL is in no chain or analysis hasn't run.
 */
export function getChainFor(store: Store, sessionId: number, url: string): RedirectChain | undefined {
    const id = store.urls.idOf(sessionId, url);
    if (id === undefined) return undefined;
    const row = store.db
        .prepare(
            `SELECT start_url_id, final_url_id, hops, hop_url_ids_json, final_status_code, is_loop, has_temporary
             FROM redirect_chains c
             WHERE c.session_id = ?
               AND (c.start_url_id = ? OR EXISTS (SELECT 1 FROM json_each(c.hop_url_ids_json) WHERE value = ?))
             ORDER BY (c.start_url_id = ?) DESC, c.start_url_id
             LIMIT 1`,
        )
        .get(sessionId, id, id, id) as Record<string, SQLInputValue> | undefined;
    if (!row) return undefined;
    const ids = JSON.parse(row['hop_url_ids_json'] as string) as number[];
    const urls = new Map(
        (store.db
            .prepare('SELECT id, url FROM urls WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))')
            .all(sessionId, row['hop_url_ids_json'] as string) as { id: number; url: string }[]).map((r) => [r.id, r.url]),
    );
    const urlOf = (i: number) => urls.get(i) ?? '';
    const finalId = row['final_url_id'] as number | null;
    return {
        startUrl: urlOf(row['start_url_id'] as number),
        finalUrl: finalId === null ? null : urlOf(finalId),
        hops: row['hops'] as number,
        hopUrls: ids.map(urlOf),
        finalStatusCode: row['final_status_code'] as number | null,
        isLoop: row['is_loop'] === 1,
        hasTemporary: row['has_temporary'] === 1,
    };
}
