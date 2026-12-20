import type { DatabaseSync } from 'node:sqlite';

/** The stored URL list of a list-mode session, in list order (positions from 0). */
export class ListRepo {
    constructor(private readonly db: DatabaseSync) {}

    /** Append URLs at positions `startPosition`, `startPosition + 1`, ... The caller manages any transaction. */
    add(sessionId: number, urls: readonly string[], startPosition: number): void {
        const stmt = this.db.prepare('INSERT INTO list_urls (session_id, position, url) VALUES (?, ?, ?)');
        urls.forEach((url, i) => stmt.run(sessionId, startPosition + i, url));
    }

    /** The list in order, `batchSize` URLs at a time (read by position, never all at once). */
    *iterate(sessionId: number, batchSize = 1000): Generator<string[]> {
        const stmt = this.db.prepare(
            'SELECT position, url FROM list_urls WHERE session_id = ? AND position > ? ORDER BY position LIMIT ?',
        );
        let after = -1;
        for (;;) {
            const rows = stmt.all(sessionId, after, batchSize) as { position: number; url: string }[];
            if (rows.length > 0) yield rows.map((r) => r.url);
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!.position;
        }
    }

    /** Every URL in order, read in batches. */
    *urls(sessionId: number): Generator<string> {
        for (const batch of this.iterate(sessionId)) yield* batch;
    }

    count(sessionId: number): number {
        return (this.db.prepare('SELECT COUNT(*) AS n FROM list_urls WHERE session_id = ?').get(sessionId) as { n: number }).n;
    }
}
