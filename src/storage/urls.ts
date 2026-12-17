import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * Interns URL strings to small per-session integer ids. Callers pass already-canonicalized URLs.
 * A Map-based LRU sits in front of the database.
 */
export class UrlRepo {
    private readonly cache = new Map<string, number>();
    /** Hot-path statements, prepared on first use (intern runs for every URL of every buffered op). */
    private stmts?: { insert: StatementSync; idOf: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly cacheSize: number = 50_000,
    ) {}

    private get statements(): { insert: StatementSync; idOf: StatementSync } {
        return (this.stmts ??= {
            insert: this.db.prepare(
                `INSERT OR IGNORE INTO urls (session_id, id, url)
                 VALUES (?, (SELECT COALESCE(MAX(id), 0) + 1 FROM urls WHERE session_id = ?), ?)`,
            ),
            idOf: this.db.prepare('SELECT id FROM urls WHERE session_id = ? AND url = ?'),
        });
    }

    private key(sessionId: number, url: string): string {
        return `${sessionId}\u0000${url}`;
    }

    private remember(k: string, id: number): void {
        this.cache.delete(k);
        this.cache.set(k, id);
        if (this.cache.size > this.cacheSize) {
            const oldest = this.cache.keys().next().value;
            if (oldest !== undefined) this.cache.delete(oldest);
        }
    }

    intern(sessionId: number, url: string): number {
        const k = this.key(sessionId, url);
        const hit = this.cache.get(k);
        if (hit !== undefined) {
            this.remember(k, hit);
            return hit;
        }
        const { insert, idOf } = this.statements;
        insert.run(sessionId, sessionId, url);
        const row = idOf.get(sessionId, url) as { id: number };
        this.remember(k, row.id);
        return row.id;
    }

    idOf(sessionId: number, url: string): number | undefined {
        const k = this.key(sessionId, url);
        const hit = this.cache.get(k);
        if (hit !== undefined) return hit;
        const row = this.statements.idOf.get(sessionId, url) as { id: number } | undefined;
        if (row) this.remember(k, row.id);
        return row?.id;
    }

    urlOf(sessionId: number, id: number): string | undefined {
        const row = this.db.prepare('SELECT url FROM urls WHERE session_id = ? AND id = ?').get(sessionId, id) as
            | { url: string }
            | undefined;
        return row?.url;
    }

    clearCache(): void {
        this.cache.clear();
    }
}
