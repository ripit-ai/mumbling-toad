/** The link graph of a session, read in batches: crawled URLs as nodes, the links between them as edges. */
import type { Store } from './store.js';

/** URL ids per batch. */
const BATCH = 1000;

export interface GraphNode {
    id: number;
    url: string;
    title: string | null;
    status: number | null;
    /** -1 for a URL robots.txt blocked. */
    depth: number | null;
    indexable: number | null;
    /** Null until the analysis has run, as is the link score. */
    inlinks: number | null;
    linkScore: number | null;
}

export interface GraphEdge {
    from: number;
    to: number;
    /** The redirect's type when the source redirects there, else `hyperlink`. */
    type: string;
    /** Links between the two pages, in this direction. */
    count: number;
    /** 1 when every one of them is nofollow. */
    nofollow: number;
}

const NODES_SQL = `SELECT u.id, u.url, p.title, p.status_code AS status, p.crawl_depth AS depth, p.is_indexable AS indexable,
    p.inlinks_count AS inlinks, p.link_score AS linkScore
FROM pages p JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
WHERE p.session_id = ? AND p.url_id > ? ORDER BY p.url_id LIMIT ${BATCH}`;

export function* graphNodes(store: Store, sessionId: number): Generator<GraphNode> {
    const batch = store.db.prepare(NODES_SQL);
    for (let after = -1; ; ) {
        const rows = batch.all(sessionId, after) as unknown as GraphNode[];
        yield* rows;
        if (rows.length < BATCH) return;
        after = rows[rows.length - 1]!.id;
    }
}

const EDGES_SQL = `SELECT l.from_url_id AS "from", l.to_url_id AS "to",
    COALESCE(MAX(CASE WHEN l.type != 'hyperlink' THEN l.type END), 'hyperlink') AS type, COUNT(*) AS count, MIN(COALESCE(l.nofollow, 0)) AS nofollow
FROM links l
JOIN pages f ON f.session_id = l.session_id AND f.url_id = l.from_url_id
JOIN pages t ON t.session_id = l.session_id AND t.url_id = l.to_url_id
WHERE l.session_id = ? AND l.from_url_id > ? AND l.from_url_id <= ? AND l.from_url_id != l.to_url_id
    AND ((l.type = 'hyperlink' AND l.is_internal = 1) OR l.type IN ('redirect', 'meta-refresh', 'javascript-redirect'))
GROUP BY l.from_url_id, l.to_url_id ORDER BY l.from_url_id, l.to_url_id`;

/** One edge per pair of crawled pages joined by internal hyperlinks or a redirect; a page's links to itself are left out. */
export function* graphEdges(store: Store, sessionId: number): Generator<GraphEdge> {
    const { last } = store.db.prepare('SELECT COALESCE(MAX(id), 0) AS last FROM urls WHERE session_id = ?').get(sessionId) as { last: number };
    const batch = store.db.prepare(EDGES_SQL);
    for (let after = -1; after < last; after += BATCH) yield* batch.all(sessionId, after, after + BATCH) as unknown as GraphEdge[];
}
