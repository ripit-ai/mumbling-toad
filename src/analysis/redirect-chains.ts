import type { SQLInputValue } from 'node:sqlite';
import type { Store } from '../storage/store.js';
import type { Analysis } from './index.js';
import { analysisTransaction, yieldToEventLoop } from './transaction.js';

/** Page rows read per batch (by seq range) before yielding to the event loop. */
const BATCH_SIZE = 5000;
/** Hops walked between yields. */
const WALK_BATCH = 5000;
/**
 * Most hops recorded per chain. A chain that reaches it stops there: not a loop, its last walked URL as
 * the final URL, final status null. This bounds the work and memory a site with many entry points into
 * one long chain can cause (each start's walk is at most this long).
 */
export const MAX_CHAIN_HOPS = 100;
/** Hop types that make a chain temporary. Client-side redirects (meta refresh, JavaScript) count as temporary. */
const TEMPORARY = new Set(['302', '303', '307', 'meta-refresh', 'javascript']);
/** Share of the progress bar spent reading rows; the rest is walking and writing. */
const READ_SHARE = 70;

export interface RedirectChain {
    startUrl: string;
    /** The page the chain ends on (crawled or not; the last walked URL when capped); null for a loop. */
    finalUrl: string | null;
    /** Redirects followed (hopUrls.length - 1). */
    hops: number;
    /** Every URL of the chain in order: start, each target, final (a loop ends on the URL it revisits). */
    hopUrls: string[];
    /** The final page's status; null for an uncrawled final URL, a loop or a capped chain. */
    finalStatusCode: number | null;
    isLoop: boolean;
    /** Any hop is a 302, 303, 307, meta refresh or JavaScript redirect. */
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
 * Builds the session's redirect chains from its redirect rows (3xx with a target, meta refresh and JavaScript redirects): one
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
        let sinceYield = 0;
        /** Count one hop walked; yields every WALK_BATCH hops. */
        const tick = async () => {
            if (++sinceYield >= WALK_BATCH) {
                sinceYield = 0;
                await yieldToEventLoop();
            }
        };
        /**
         * After a capped chain: mark the rest of its path visited (stopping at the first visited row), so
         * those rows aren't taken for a pure cycle. Each row is marked once, so all of these cost O(rows).
         */
        const markRest = async (from: number) => {
            let cur: number | undefined = from;
            while (cur !== undefined && hops.has(cur) && !visited.has(cur)) {
                visited.add(cur);
                cur = hops.get(cur)!.target;
                await tick();
            }
        };
        const walk = async (start: number, pureCycle: boolean): Promise<ChainIds> => {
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
                await tick();
                if (seen.has(next)) return { start, path, final: null, finalStatus: null, isLoop: true, hasTemporary };
                seen.add(next);
                if (!hops.has(next)) {
                    return { start, path, final: next, finalStatus: finalStatus(next), isLoop: false, hasTemporary };
                }
                if (path.length - 1 >= MAX_CHAIN_HOPS) {
                    await markRest(next);
                    // A pure cycle is a loop by construction, even when it is longer than the cap.
                    if (pureCycle) return { start, path, final: null, finalStatus: null, isLoop: true, hasTemporary };
                    return { start, path, final: next, finalStatus: null, isLoop: false, hasTemporary };
                }
                cur = next;
            }
        };

        // Memory is bounded by the cap: at most MAX_CHAIN_HOPS + 1 ids per redirect row.
        const chains: ChainIds[] = [];
        for (const id of hops.keys()) {
            if (targets.has(id)) continue;
            chains.push(await walk(id, false));
        }
        // What no start reached is a pure cycle (every row has one target, so an unreached row's
        // predecessors never end; capped chains marked their rest visited); seq order makes the first row
        // seen of each cycle its lowest seq.
        for (const id of hops.keys()) {
            if (visited.has(id)) continue;
            chains.push(await walk(id, true));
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

const CHAIN_COLUMNS = 'start_url_id, final_url_id, hops, hop_url_ids_json, final_status_code, is_loop, has_temporary';

/** The URLs of the ids in a JSON array of url ids. */
function urlsOf(store: Store, sessionId: number, idsJson: string): Map<number, string> {
    const rows = store.db
        .prepare('SELECT id, url FROM urls WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))')
        .all(sessionId, idsJson) as { id: number; url: string }[];
    return new Map(rows.map((r) => [r.id, r.url]));
}

/** A `redirect_chains` row as a RedirectChain, its URLs looked up in `urls`. */
function toChain(row: Record<string, SQLInputValue>, urls: Map<number, string>): RedirectChain {
    const ids = JSON.parse(row['hop_url_ids_json'] as string) as number[];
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

/**
 * The chain `url` belongs to: the chain starting at it, else one that passes through or ends on it
 * (lowest start id first). Undefined when the URL is in no chain or analysis hasn't run.
 */
export function getChainFor(store: Store, sessionId: number, url: string): RedirectChain | undefined {
    const id = store.urls.idOf(sessionId, url);
    if (id === undefined) return undefined;
    const row = store.db
        .prepare(
            `SELECT ${CHAIN_COLUMNS}
             FROM redirect_chains c
             WHERE c.session_id = ?
               AND (c.start_url_id = ? OR EXISTS (SELECT 1 FROM json_each(c.hop_url_ids_json) WHERE value = ?))
             ORDER BY (c.start_url_id = ?) DESC, c.start_url_id
             LIMIT 1`,
        )
        .get(sessionId, id, id, id) as Record<string, SQLInputValue> | undefined;
    if (!row) return undefined;
    return toChain(row, urlsOf(store, sessionId, row['hop_url_ids_json'] as string));
}

/**
 * Stream the session's redirect chains in start url id order, `batchSize` rows per read (keyset paged on
 * the primary key). Each batch's URLs are looked up in one statement.
 */
export function* iterateChains(store: Store, sessionId: number, batchSize = BATCH_SIZE): Generator<RedirectChain> {
    const stmt = store.db.prepare(
        `SELECT ${CHAIN_COLUMNS} FROM redirect_chains WHERE session_id = ? AND start_url_id > ? ORDER BY start_url_id LIMIT ?`,
    );
    let after = -1;
    for (;;) {
        const rows = stmt.all(sessionId, after, batchSize) as Record<string, SQLInputValue>[];
        if (rows.length === 0) return;
        const ids = new Set<number>();
        for (const r of rows) for (const id of JSON.parse(r['hop_url_ids_json'] as string) as number[]) ids.add(id);
        const urls = urlsOf(store, sessionId, JSON.stringify([...ids]));
        for (const r of rows) yield toChain(r, urls);
        if (rows.length < batchSize) return;
        after = rows[rows.length - 1]!['start_url_id'] as number;
    }
}
