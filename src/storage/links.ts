import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { UrlRepo } from './urls.js';

export type LinkType = 'hyperlink' | 'canonical' | 'redirect' | 'meta-refresh' | 'javascript-redirect' | 'hreflang';

export interface LinkInput {
    toUrl: string;
    type: LinkType;
    anchor: string;
    rel: string;
    nofollow: boolean;
    isInternal: boolean;
    position: number;
}

export interface LinkRow extends LinkInput {
    fromUrl: string;
    /** The source page's status code; null when the source has no page row or no response. */
    fromStatus: number | null;
}

type Row = Record<string, SQLInputValue>;

const SELECT = `
SELECT f.url AS from_url, t.url AS to_url, l.type, l.anchor, l.rel, l.nofollow, l.is_internal, l.position,
       fp.status_code AS from_status
FROM links l
JOIN urls f ON f.session_id = l.session_id AND f.id = l.from_url_id
JOIN urls t ON t.session_id = l.session_id AND t.id = l.to_url_id
LEFT JOIN pages fp ON fp.session_id = l.session_id AND fp.url_id = l.from_url_id`;

/**
 * A batch of a session's broken internal hyperlinks (session id, rowid lower bound exclusive, limit). NOT
 * INDEXED forces a rowid range scan, as link-score's EDGE_SQL does, so a batch never sorts the session.
 */
const BROKEN_SQL = `SELECT l.rowid AS rid, f.url AS source, t.url AS target, l.anchor, tp.status_code AS status
FROM links l NOT INDEXED
JOIN pages tp ON tp.session_id = l.session_id AND tp.url_id = l.to_url_id
JOIN urls f ON f.session_id = l.session_id AND f.id = l.from_url_id
JOIN urls t ON t.session_id = l.session_id AND t.id = l.to_url_id
WHERE l.session_id = ? AND l.rowid > ? AND l.type = 'hyperlink' AND l.is_internal = 1 AND tp.status_code >= 400
ORDER BY l.rowid LIMIT ?`;

function toRow(r: Row): LinkRow {
    return {
        fromUrl: r['from_url'] as string,
        toUrl: r['to_url'] as string,
        type: r['type'] as LinkType,
        anchor: (r['anchor'] as string | null) ?? '',
        rel: (r['rel'] as string | null) ?? '',
        nofollow: r['nofollow'] === 1,
        isInternal: r['is_internal'] === 1,
        position: (r['position'] as number | null) ?? 0,
        fromStatus: (r['from_status'] as number | null) ?? null,
    };
}

/** The link graph: edges between interned URLs of a session. Lists page with offset/limit. */
export class LinkRepo {
    /** replaceFrom's statements, prepared on first use (it runs in every buffered page op). */
    private stmts?: { deleteFrom: StatementSync; insert: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
    ) {}

    private get statements(): { deleteFrom: StatementSync; insert: StatementSync } {
        return (this.stmts ??= {
            deleteFrom: this.db.prepare('DELETE FROM links WHERE session_id = ? AND from_url_id = ?'),
            insert: this.db.prepare(
                `INSERT INTO links (session_id, from_url_id, to_url_id, type, anchor, rel, nofollow, is_internal, position)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ),
        });
    }

    /**
     * Replace every edge out of `fromUrl` with `links` (delete, then insert). Inside an open transaction
     * (a write-buffer op) it runs there; otherwise it opens its own, so a call is always all-or-nothing.
     */
    replaceFrom(sessionId: number, fromUrl: string, links: readonly LinkInput[]): void {
        if (this.db.isTransaction) {
            this.replaceInTransaction(sessionId, fromUrl, links);
            return;
        }
        this.db.exec('BEGIN IMMEDIATE');
        try {
            this.replaceInTransaction(sessionId, fromUrl, links);
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            this.urls.clearCache();
            throw e;
        }
    }

    private replaceInTransaction(sessionId: number, fromUrl: string, links: readonly LinkInput[]): void {
        const fromId = this.urls.intern(sessionId, fromUrl);
        const { deleteFrom, insert } = this.statements;
        deleteFrom.run(sessionId, fromId);
        if (links.length === 0) return;
        for (const l of links) {
            insert.run(
                sessionId, fromId, this.urls.intern(sessionId, l.toUrl), l.type, l.anchor, l.rel,
                l.nofollow ? 1 : 0, l.isInternal ? 1 : 0, l.position,
            );
        }
    }

    /** Edges into `url`, in insertion order. */
    inlinks(sessionId: number, url: string, offset: number, limit: number): LinkRow[] {
        const id = this.urls.idOf(sessionId, url);
        if (id === undefined) return [];
        return this.db
            .prepare(`${SELECT} WHERE l.session_id = ? AND l.to_url_id = ? ORDER BY l.rowid LIMIT ? OFFSET ?`)
            .all(sessionId, id, limit, offset)
            .map((r) => toRow(r as Row));
    }

    /** Edges out of `url`, in document order. */
    outlinks(sessionId: number, url: string, offset: number, limit: number): LinkRow[] {
        const id = this.urls.idOf(sessionId, url);
        if (id === undefined) return [];
        return this.db
            .prepare(`${SELECT} WHERE l.session_id = ? AND l.from_url_id = ? ORDER BY l.position, l.rowid LIMIT ? OFFSET ?`)
            .all(sessionId, id, limit, offset)
            .map((r) => toRow(r as Row));
    }

    /** Internal hyperlinks whose target page answered 4xx or 5xx, in link rowid order (keyset paged). */
    *brokenLinks(
        sessionId: number,
        batchSize = 5000,
    ): Generator<{ source: string; target: string; anchor: string; status: number }> {
        const stmt = this.db.prepare(BROKEN_SQL);
        let after = 0;
        for (;;) {
            const rows = stmt.all(sessionId, after, batchSize) as Row[];
            for (const r of rows) {
                yield {
                    source: r['source'] as string,
                    target: r['target'] as string,
                    anchor: (r['anchor'] as string | null) ?? '',
                    status: r['status'] as number,
                };
            }
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!['rid'] as number;
        }
    }

    countInlinks(sessionId: number, url: string): number {
        return this.count(sessionId, url, 'to_url_id');
    }

    countOutlinks(sessionId: number, url: string): number {
        return this.count(sessionId, url, 'from_url_id');
    }

    private count(sessionId: number, url: string, column: 'to_url_id' | 'from_url_id'): number {
        const id = this.urls.idOf(sessionId, url);
        if (id === undefined) return 0;
        const row = this.db
            .prepare(`SELECT COUNT(*) AS n FROM links WHERE session_id = ? AND ${column} = ?`)
            .get(sessionId, id) as { n: number };
        return row.n;
    }
}
