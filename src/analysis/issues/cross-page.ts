/**
 * Producers of analysis-scope issues: checks that compare pages or follow edges, so they read the whole
 * session instead of one page. Each reads in batches of BATCH_SIZE rows, yielding between them, and
 * returns its hits; the issues analysis writes them.
 */
import type { SQLInputValue } from 'node:sqlite';
import type { Store } from '../../storage/store.js';
import { yieldToEventLoop } from '../transaction.js';
import { normalizeText } from './pixel-width.js';
import { THRESHOLDS } from './thresholds.js';
import { countOf, type AnalysisHit } from './types.js';

/** Rows read per batch before yielding to the event loop (a batch stays near 60 ms at 100k pages). */
const BATCH_SIZE = 1000;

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
 * of distinct such targets. The plan is pinned: left to itself, SQLite drives from `links` by session
 * and reads every edge of the session for each batch (about 270 ms at 1M edges). CROSS JOIN keeps the
 * join order and INDEXED BY reads just the batch's seq range of source pages, then their edges.
 */
export async function linkHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT s.url_id,
                COUNT(DISTINCT CASE WHEN t.status_code >= 400 THEN l.to_url_id END) AS broken,
                COUNT(DISTINCT CASE WHEN t.status_code BETWEEN 300 AND 399 THEN l.to_url_id END) AS redirecting
         FROM pages s INDEXED BY pages_session_seq
         CROSS JOIN links l ON l.session_id = s.session_id AND l.from_url_id = s.url_id
         CROSS JOIN pages t ON t.session_id = l.session_id AND t.url_id = l.to_url_id
         WHERE s.session_id = ? AND s.seq > ? AND s.seq <= ? AND l.type = 'hyperlink' AND l.is_internal = 1
           AND t.status_code >= 300
         GROUP BY s.url_id
         HAVING broken > 0 OR redirecting > 0
         ORDER BY s.seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            const broken = r['broken'] as number;
            const redirecting = r['redirecting'] as number;
            if (broken > 0) hits.push({ urlId, issueId: 'links-to-broken', detail: countOf(broken, 'broken target') });
            if (redirecting > 0) hits.push({ urlId, issueId: 'links-to-redirect', detail: countOf(redirecting, 'redirecting target') });
        },
    );
    return hits;
}

/**
 * Image issues on the crawled pages that show the images (each counts distinct image URLs): alt
 * attributes missing, empty or over THRESHOLDS.imageAltMaxChars; width or height missing; and, for
 * fetched images, broken (4xx/5xx or no response) or larger than THRESHOLDS.imageMaxBytes as declared.
 * Pinned like linkHits: a batch of pages by seq, then their images.
 */
export async function imageHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    const counts: [issueId: string, column: string][] = [
        ['images-missing-alt', 'missing_alt'],
        ['images-empty-alt', 'empty_alt'],
        ['images-long-alt', 'long_alt'],
        ['images-missing-size-attributes', 'no_size'],
        ['images-broken', 'broken'],
        ['images-over-100kb', 'heavy'],
    ];
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT s.url_id,
                COUNT(DISTINCT CASE WHEN pi.alt IS NULL THEN pi.image_url_id END) AS missing_alt,
                COUNT(DISTINCT CASE WHEN trim(pi.alt) = '' THEN pi.image_url_id END) AS empty_alt,
                COUNT(DISTINCT CASE WHEN length(pi.alt) > ${THRESHOLDS.imageAltMaxChars} THEN pi.image_url_id END) AS long_alt,
                COUNT(DISTINCT CASE WHEN pi.has_width = 0 OR pi.has_height = 0 THEN pi.image_url_id END) AS no_size,
                COUNT(DISTINCT CASE WHEN i.status_code >= 400 OR i.fetch_status = 'network-error' THEN pi.image_url_id END) AS broken,
                COUNT(DISTINCT CASE WHEN i.size_bytes > ${THRESHOLDS.imageMaxBytes} THEN pi.image_url_id END) AS heavy
         FROM pages s INDEXED BY pages_session_seq
         CROSS JOIN page_images pi ON pi.session_id = s.session_id AND pi.page_url_id = s.url_id
         LEFT JOIN images i ON i.session_id = pi.session_id AND i.url_id = pi.image_url_id
         WHERE s.session_id = ? AND s.seq > ? AND s.seq <= ?
         GROUP BY s.url_id
         ORDER BY s.seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            for (const [issueId, column] of counts) {
                const n = r[column] as number;
                if (n > 0) hits.push({ urlId, issueId, detail: countOf(n, 'image') });
            }
        },
    );
    return hits;
}

/**
 * Sitemap issues on crawled pages: listed but not linked from another crawled page (the first page crawled,
 * the start page, is exempt), listed but redirecting, failing or not answering, listed but not indexable,
 * listed in two or more sitemaps, and indexable 200 pages no sitemap lists (only when some sitemap listing
 * URLs was read). Sitemaps over the protocol limits are one site-level hit on the start page.
 */
export async function sitemapHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    const anyRead = store.db
        .prepare(`SELECT 1 FROM sitemaps WHERE session_id = ? AND status_code BETWEEN 200 AND 299 AND url_count > 0 LIMIT 1`)
        .get(sessionId) !== undefined;
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT s.url_id, s.seq, s.status_code, s.fetch_status, s.is_indexable,
                (SELECT COUNT(*) FROM sitemap_urls su WHERE su.session_id = s.session_id AND su.url_id = s.url_id) AS sitemaps,
                CASE WHEN s.seq > 1 AND EXISTS (
                    SELECT 1 FROM sitemap_urls su WHERE su.session_id = s.session_id AND su.url_id = s.url_id
                ) THEN EXISTS (
                    SELECT 1 FROM links l
                    JOIN pages f ON f.session_id = l.session_id AND f.url_id = l.from_url_id
                    WHERE l.session_id = s.session_id AND l.to_url_id = s.url_id AND l.from_url_id != s.url_id
                      AND l.type = 'hyperlink' AND l.is_internal = 1
                ) END AS linked
         FROM pages s INDEXED BY pages_session_seq
         WHERE s.session_id = ? AND s.seq > ? AND s.seq <= ?
         ORDER BY s.seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            const listed = r['sitemaps'] as number;
            const status = r['status_code'] as number | null;
            const ok = r['fetch_status'] === 'ok';
            if (listed === 0) {
                if (anyRead && ok && r['is_indexable'] === 1 && status !== null && status >= 200 && status < 300) {
                    hits.push({ urlId, issueId: 'sitemap-missing', detail: null });
                }
                return;
            }
            if (r['linked'] === 0) hits.push({ urlId, issueId: 'sitemap-orphan', detail: null });
            if (status === null || status < 200 || status >= 300) {
                hits.push({ urlId, issueId: 'sitemap-non-200', detail: status === null ? 'no response' : String(status) });
            } else if (ok && r['is_indexable'] !== 1) {
                hits.push({ urlId, issueId: 'sitemap-non-indexable', detail: null });
            }
            if (listed > 1) hits.push({ urlId, issueId: 'sitemap-multiple', detail: countOf(listed, 'sitemap') });
        },
    );
    const { n: tooLarge } = store.db
        .prepare('SELECT COUNT(*) AS n FROM sitemaps WHERE session_id = ? AND over_limit = 1')
        .get(sessionId) as { n: number };
    const start = store.db.prepare('SELECT url_id FROM pages WHERE session_id = ? AND seq = 1').get(sessionId) as { url_id: number } | undefined;
    if (tooLarge > 0 && start) hits.push({ urlId: start.url_id, issueId: 'sitemap-too-large', detail: countOf(tooLarge, 'sitemap') });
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

/** The `to_url_id` of the first canonical edge out of `{alias}.url_id` (lowest position, self canonicals skipped). */
const firstCanonical = (alias: string) =>
    `(SELECT c.to_url_id FROM links c
      WHERE c.session_id = ${alias}.session_id AND c.from_url_id = ${alias}.url_id AND c.type = 'canonical' AND c.to_url_id != c.from_url_id
      ORDER BY c.position, c.rowid LIMIT 1)`;

/**
 * Canonical target issues on each OK source page, about its first canonical to another URL: the target
 * has a row and is not a 200 or is noindex; the target itself canonicalizes to a third URL (a chain); no
 * hyperlink in the session points at the target. The detail is the target URL.
 */
export async function canonicalHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT s.url_id, s.target_id, tu.url AS target_url,
                (t.url_id IS NOT NULL AND (t.status_code IS NULL OR t.status_code != 200
                    OR t.indexability_reasons_json LIKE '%noindex%')) AS non_indexable,
                (${firstCanonical('t')} != s.url_id) IS 1 AS chained,
                NOT EXISTS (SELECT 1 FROM links h WHERE h.session_id = s.session_id AND h.to_url_id = s.target_id
                            AND h.type = 'hyperlink') AS unlinked
         FROM (SELECT p.session_id, p.url_id, p.seq, ${firstCanonical('p')} AS target_id FROM pages p
               WHERE p.session_id = ? AND p.seq > ? AND p.seq <= ? AND p.fetch_status = 'ok') s
         JOIN urls tu ON tu.session_id = s.session_id AND tu.id = s.target_id
         LEFT JOIN pages t ON t.session_id = s.session_id AND t.url_id = s.target_id
         ORDER BY s.seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            const detail = r['target_url'] as string;
            if (r['non_indexable'] === 1) hits.push({ urlId, issueId: 'canonical-target-non-indexable', detail });
            if (r['chained'] === 1) hits.push({ urlId, issueId: 'canonical-chain', detail });
            if (r['unlinked'] === 1) hits.push({ urlId, issueId: 'canonical-unlinked', detail });
        },
    );
    return hits;
}

/**
 * Architecture issues on OK pages, from the inlink counts (so run after the inlink counts analysis):
 * exactly one unique inlink, or none on a page other than the start page (an orphan, reached only by a
 * redirect or a canonical).
 */
export async function architectureHits(store: Store, sessionId: number): Promise<AnalysisHit[]> {
    const hits: AnalysisHit[] = [];
    await forEachSeqBatch(
        store,
        sessionId,
        `SELECT url_id, unique_inlinks_count FROM pages
         WHERE session_id = ? AND seq > ? AND seq <= ? AND fetch_status = 'ok'
           AND (unique_inlinks_count = 1 OR (crawl_depth > 0 AND unique_inlinks_count = 0))
         ORDER BY seq`,
        (r) => {
            const urlId = r['url_id'] as number;
            const issueId = r['unique_inlinks_count'] === 1 ? 'arch-single-inlink' : 'arch-orphan';
            hits.push({ urlId, issueId, detail: null });
        },
    );
    return hits;
}
