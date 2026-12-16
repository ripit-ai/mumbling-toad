import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './db.js';
import { PageRepo } from './pages.js';
import { SessionRepo } from './sessions.js';
import { UrlRepo } from './urls.js';
import { WriteBuffer } from './write-buffer.js';

export class Store {
    private constructor(
        readonly path: string,
        readonly db: DatabaseSync,
        readonly sessions: SessionRepo,
        readonly urls: UrlRepo,
        readonly pages: PageRepo,
        readonly buffer: WriteBuffer,
    ) {}

    static open(path: string): Store {
        const db = openDatabase(path);
        const urls = new UrlRepo(db);
        return new Store(path, db, new SessionRepo(db), urls, new PageRepo(db, urls), new WriteBuffer(db));
    }

    /** Flushes and stops the buffer, then closes the database. */
    close(): void {
        this.buffer.stop();
        try {
            this.buffer.flush();
        } finally {
            this.db.close();
        }
    }
}
