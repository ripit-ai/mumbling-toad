/** The Custom view's rows: pages with custom search and extraction values. */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export interface CustomRow {
    url: string;
    values: Record<string, string | number>;
}

/** Pages where one rule hits: a search count above 0 or of 0 (`!contains`), or a non-empty extraction. */
export interface CustomFilter {
    name: string;
    hit: 'count>0' | 'count=0' | 'non-empty';
}

const HIT_SQL: Record<CustomFilter['hit'], string> = {
    'count>0': "typeof(v) = 'integer' AND v > 0",
    'count=0': "typeof(v) = 'integer' AND v = 0",
    'non-empty': "typeof(v) = 'text' AND v != ''",
};

export class CustomRepo {
    constructor(private readonly db: DatabaseSync) {}

    /** The WHERE clause and its parameters (rule names are `[A-Za-z0-9 _-]`, so they need no escaping in the path). */
    private where(sessionId: number, filter?: CustomFilter): { sql: string; params: SQLInputValue[] } {
        if (!filter) return { sql: 'p.session_id = ? AND p.custom_json IS NOT NULL', params: [sessionId] };
        return {
            sql: `p.session_id = ? AND p.custom_json IS NOT NULL AND EXISTS (
                SELECT 1 FROM (SELECT json_extract(p.custom_json, '$."' || ? || '"') AS v) WHERE ${HIT_SQL[filter.hit]})`,
            params: [sessionId, filter.name],
        };
    }

    count(sessionId: number, filter?: CustomFilter): number {
        const { sql, params } = this.where(sessionId, filter);
        return (this.db.prepare(`SELECT COUNT(*) AS n FROM pages p WHERE ${sql}`).get(...params) as { n: number }).n;
    }

    /** Rows `offset .. offset + limit - 1` in crawl order. */
    window(sessionId: number, offset: number, limit: number, filter?: CustomFilter): CustomRow[] {
        const { sql, params } = this.where(sessionId, filter);
        const rows = this.db.prepare(
            `SELECT u.url, p.custom_json FROM pages p JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
             WHERE ${sql} ORDER BY p.seq LIMIT ? OFFSET ?`,
        ).all(...params, limit, offset) as { url: string; custom_json: string }[];
        return rows.map((r) => ({ url: r.url, values: JSON.parse(r.custom_json) as Record<string, string | number> }));
    }

    /** Every row, read in batches. */
    *iterate(sessionId: number, batchSize: number): Generator<CustomRow> {
        for (let offset = 0; ; offset += batchSize) {
            const rows = this.window(sessionId, offset, batchSize);
            yield* rows;
            if (rows.length < batchSize) return;
        }
    }
}
