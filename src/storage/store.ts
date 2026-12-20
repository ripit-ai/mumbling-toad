import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './db.js';
import { removeSessionScreenshots } from './paths.js';
import { ImageRepo } from './images.js';
import { SitemapRepo } from './sitemaps.js';
import { ListRepo } from './lists.js';
import { CustomRepo } from './custom.js';
import { CompareRepo } from './compare.js';
import { IssueRepo } from './issues.js';
import { LinkRepo } from './links.js';
import { PageRepo } from './pages.js';
import { StructureRepo } from './structure.js';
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
        readonly links: LinkRepo,
        readonly issues: IssueRepo,
        readonly images: ImageRepo,
        readonly sitemaps: SitemapRepo,
        readonly lists: ListRepo,
        readonly custom: CustomRepo,
        readonly compare: CompareRepo,
        readonly structure: StructureRepo,
    ) {}

    static open(path: string): Store {
        const db = openDatabase(path);
        const urls = new UrlRepo(db);
        const buffer = new WriteBuffer(db, { onRollback: () => urls.clearCache() });
        const issues = new IssueRepo(db, urls);
        return new Store(
            path, db, new SessionRepo(db), urls, new PageRepo(db, urls, issues), buffer, new LinkRepo(db, urls), issues,
            new ImageRepo(db, urls), new SitemapRepo(db, urls), new ListRepo(db), new CustomRepo(db), new CompareRepo(db),
            new StructureRepo(db),
        );
    }

    /**
     * Delete a session and its data. Later code must delete sessions through this method (not
     * `sessions.delete` directly) so the url-id cache never holds ids of removed rows.
     * Returns a warning to show when the rows were deleted but the screenshot folder couldn't be removed.
     */
    deleteSession(id: number): string | null {
        this.sessions.delete(id);
        this.urls.clearCache();
        return removeSessionScreenshots(this.path, id);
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
