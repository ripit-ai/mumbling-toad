import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APPLICATION_ID, MIGRATIONS, SCHEMA_VERSION, V1_SESSION_COLUMNS } from './schema.js';

export { APPLICATION_ID, MIGRATIONS, SCHEMA_VERSION };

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
        // Inspect before touching anything: pragmas such as WAL, and migrations, modify the file.
        const notOurs = (detail?: string) =>
            new SchemaError(`${path} is not a MumblingToad database${detail ? ` (${detail})` : ''}`);
        let version: number;
        let applicationId: number;
        let tableCount: number;
        let sessionColumns: Set<string>;
        try {
            version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
            applicationId = (db.prepare('PRAGMA application_id').get() as { application_id: number })
                .application_id;
            tableCount = (
                db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as {
                    n: number;
                }
            ).n;
            sessionColumns = new Set(
                db.prepare("SELECT name FROM pragma_table_info('sessions')").all().map((r) => r['name'] as string),
            );
        } catch (err) {
            throw notOurs(err instanceof Error ? err.message : String(err));
        }
        if (applicationId !== 0 && applicationId !== APPLICATION_ID) throw notOurs();
        if (version === 0) {
            if (tableCount > 0) throw notOurs();
        } else if (applicationId !== APPLICATION_ID) {
            // Databases created before APPLICATION_ID existed: recognise them by the sessions table.
            if (!V1_SESSION_COLUMNS.every((c) => sessionColumns.has(c))) throw notOurs();
        }
        if (version > SCHEMA_VERSION) {
            throw new SchemaError(
                `${path} has schema version ${version}, but this version of MumblingToad only understands up to ${SCHEMA_VERSION}. Please upgrade MumblingToad.`,
            );
        }

        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
            PRAGMA temp_store = MEMORY;
        `);
        migrate(db);
        if (applicationId !== APPLICATION_ID) db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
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
