import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';

export { MIGRATIONS, SCHEMA_VERSION };

export class SchemaError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SchemaError';
    }
}

/**
 * Open (creating if needed) a crawl database, set pragmas and migrate to the current schema.
 * Newer-version, foreign and non-SQLite files are refused without being modified.
 */
export function openDatabase(path: string): DatabaseSync {
    if (path !== ':memory:') prepareDbFile(path);

    const db = new DatabaseSync(path);
    try {
        // Inspect before touching anything (pragmas such as WAL would modify the file).
        let version: number;
        let tableCount: number;
        try {
            version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
            tableCount = (
                db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as {
                    n: number;
                }
            ).n;
        } catch (err) {
            throw new SchemaError(
                `${path} is not a MumblingToad database (${err instanceof Error ? err.message : String(err)})`,
            );
        }
        if (version > SCHEMA_VERSION) {
            throw new SchemaError(
                `${path} has schema version ${version}, but this version of MumblingToad only understands up to ${SCHEMA_VERSION}. Please upgrade MumblingToad.`,
            );
        }
        if (version === 0 && tableCount > 0) {
            throw new SchemaError(`${path} is not a MumblingToad database`);
        }

        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
            PRAGMA temp_store = MEMORY;
        `);
        migrate(db);
        return db;
    } catch (err) {
        db.close();
        throw err;
    }
}

/**
 * Create the database's directory (0700) and file (0600) if they don't exist yet, so crawl data
 * isn't readable by other users. Existing directories and files keep their modes. No modes on win32.
 */
function prepareDbFile(path: string): void {
    const posix = process.platform !== 'win32';
    const dir = dirname(path);
    if (!existsSync(dir)) {
        // mkdir's mode is masked by the umask; chmod the directory we created to be exact.
        const created = mkdirSync(dir, { recursive: true, ...(posix ? { mode: 0o700 } : {}) });
        if (posix && created !== undefined) chmodSync(dir, 0o700);
    }
    if (posix && !existsSync(path)) {
        // 'wx' fails if another process created it meanwhile; that file is theirs, so leave it.
        try {
            closeSync(openSync(path, 'wx', 0o600));
            chmodSync(path, 0o600);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
    }
}

/** Run all pending migrations in a single transaction. */
export function migrate(db: DatabaseSync): void {
    const current = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (current >= SCHEMA_VERSION) return;
    db.exec('BEGIN IMMEDIATE');
    try {
        for (let i = current; i < SCHEMA_VERSION; i++) {
            db.exec(MIGRATIONS[i] as string);
        }
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
}
