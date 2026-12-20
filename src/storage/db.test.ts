import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { APPLICATION_ID, MIGRATIONS, openDatabase, SchemaError } from './db.js';
import { NO_AUDIT_FIELDS } from '../crawler/types.js';
import { Store } from './store.js';
import { tmpDir, tmpFile } from './test-helpers.js';

describe('openDatabase', () => {
    it('creates schema at the current version with WAL', () => {
        const db = openDatabase(tmpFile());
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
        const tables = db
            .prepare("select name from sqlite_master where type='table' order by name")
            .all()
            .map((r) => r['name']);
        expect(tables).toEqual(
            expect.arrayContaining(['links', 'page_issues', 'pages', 'queue', 'redirect_chains', 'sessions', 'urls']),
        );
        db.close();
    });

    it('upgrades a version 3 database: old page rows read null audit fields', () => {
        const path = tmpFile();
        const raw = new DatabaseSync(path);
        for (const m of MIGRATIONS.slice(0, 3)) raw.exec(m);
        raw.exec('PRAGMA user_version = 3');
        raw.exec(`INSERT INTO sessions (id,start_url,options_json,status,created_at,updated_at) VALUES (1,'https://e.com/','{}','finished',0,0);
                  INSERT INTO urls VALUES (1,1,'https://e.com/');
                  INSERT INTO pages (session_id,url_id,seq,fetch_status,title) VALUES (1,1,1,'ok','Old');`);
        raw.close();
        const store = Store.open(path);
        const p = store.pages.getByUrl(1, 'https://e.com/')!;
        expect(p.title).toBe('Old');
        expect(p).toMatchObject({ ...NO_AUDIT_FIELDS, linkScore: null });
        store.close();
    });

    it('supports in-memory databases', () => {
        const db = openDatabase(':memory:');
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        db.close();
    });

    it('is idempotent on reopen', () => {
        const p = tmpFile();
        openDatabase(p).close();
        expect(() => openDatabase(p).close()).not.toThrow();
    });

    it('creates missing parent directories', () => {
        const p = join(tmpDir(), 'a/b/c.db');
        openDatabase(p).close();
        expect(existsSync(p)).toBe(true);
    });

    it('refuses newer schema version', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
        raw.exec('PRAGMA user_version = 99');
        raw.close();
        const before = readFileSync(p);
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(() => openDatabase(p)).toThrow(/schema version 99.*Please upgrade/);
        expect(readFileSync(p)).toEqual(before);
    });

    it('refuses foreign database and leaves it untouched', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec('create table other(x)');
        raw.close();
        const before = readFileSync(p);
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(readFileSync(p)).toEqual(before);
    });

    for (const version of [1, 2]) {
        it(`refuses a foreign database at user_version ${version} and leaves it byte-identical`, () => {
            const p = tmpFile();
            const raw = new DatabaseSync(p);
            raw.exec('create table other(x)');
            raw.exec(`PRAGMA user_version = ${version}`);
            raw.close();
            const before = readFileSync(p);
            expect(() => openDatabase(p)).toThrow(SchemaError);
            expect(() => openDatabase(p)).toThrow(/is not a MumblingToad database/);
            expect(readFileSync(p)).toEqual(before);
            expect(existsSync(`${p}-wal`)).toBe(false);
            expect(existsSync(`${p}-shm`)).toBe(false);
        });
    }

    it('refuses a database with a sessions table of another shape', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec('create table sessions(id integer primary key, token text)');
        raw.exec('PRAGMA user_version = 2');
        raw.close();
        const before = readFileSync(p);
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(readFileSync(p)).toEqual(before);
        expect(existsSync(`${p}-wal`)).toBe(false);
    });

    it('refuses a database whose application_id belongs to another application', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS) raw.exec(m);
        raw.exec('PRAGMA application_id = 12345');
        raw.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
        raw.close();
        const before = readFileSync(p);
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(readFileSync(p)).toEqual(before);
    });

    it('stamps new databases with the MumblingToad application_id', () => {
        const db = openDatabase(tmpFile());
        expect(db.prepare('PRAGMA application_id').get()).toEqual({ application_id: APPLICATION_ID });
        db.close();
    });

    it('accepts and stamps a pre-application_id MumblingToad database (sessions columns match)', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec((MIGRATIONS[0] as string).replace(/PRAGMA application_id = \d+;/, ''));
        raw.exec('PRAGMA application_id = 0');
        raw.exec('PRAGMA user_version = 1');
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('PRAGMA application_id').get()).toEqual({ application_id: APPLICATION_ID });
        db.close();
    });

    it('refuses non-sqlite file', () => {
        const p = tmpFile();
        writeFileSync(p, 'hello'.repeat(100));
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(() => openDatabase(p)).toThrow(/is not a MumblingToad database/);
        expect(readFileSync(p, 'utf8')).toBe('hello'.repeat(100));
    });

    it('upgrades a version 2 database to 3, keeping rows with a null screenshot_path', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec(MIGRATIONS[0] as string);
        raw.exec(MIGRATIONS[1] as string);
        raw.exec('PRAGMA user_version = 2');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'running', 0, 0)`);
        raw.exec(`INSERT INTO urls (session_id, id, url) VALUES (1, 1, 'https://a.test/')`);
        raw.exec(`INSERT INTO pages (session_id, url_id, seq, fetch_status) VALUES (1, 1, 1, 'ok')`);
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('SELECT fetch_status, screenshot_path FROM pages').get()).toEqual({
            fetch_status: 'ok',
            screenshot_path: null,
        });
        db.close();
    });

    it('upgrades a version 11 database to 12: existing pages have no TTFB or HTML size', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 11)) raw.exec(m);
        raw.exec('PRAGMA user_version = 11');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.exec(`INSERT INTO urls (session_id, id, url) VALUES (1, 1, 'https://a.test/')`);
        raw.exec(`INSERT INTO pages (session_id, url_id, seq, fetch_status) VALUES (1, 1, 1, 'ok')`);
        raw.close();
        const store = Store.open(p);
        expect(store.pages.getByUrl(1, 'https://a.test/')).toMatchObject({ fetchStatus: 'ok', ttfbMs: null, htmlBytes: null });
        store.close();
    });

    it('upgrades a version 12 database to 13: existing pages have no accessibility result', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 12)) raw.exec(m);
        raw.exec('PRAGMA user_version = 12');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.exec(`INSERT INTO urls (session_id, id, url) VALUES (1, 1, 'https://a.test/')`);
        raw.exec(`INSERT INTO pages (session_id, url_id, seq, fetch_status) VALUES (1, 1, 1, 'ok')`);
        raw.close();
        const store = Store.open(p);
        expect(store.pages.getByUrl(1, 'https://a.test/')).toMatchObject({ fetchStatus: 'ok', accessibility: null });
        store.close();
    });

    it('upgrades a version 13 database to 14: existing pages were not spell checked', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 13)) raw.exec(m);
        raw.exec('PRAGMA user_version = 13');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.exec(`INSERT INTO urls (session_id, id, url) VALUES (1, 1, 'https://a.test/')`);
        raw.exec(`INSERT INTO pages (session_id, url_id, seq, fetch_status) VALUES (1, 1, 1, 'ok')`);
        raw.close();
        const store = Store.open(p);
        expect(store.pages.getByUrl(1, 'https://a.test/')).toMatchObject({ fetchStatus: 'ok', spelling: null });
        expect(store.sessions.get(1)!.options).toMatchObject({ spelling: false, spellingIgnore: [] });
        store.close();
    });

    it('upgrades a version 6 database to 7: existing sessions are spider sessions with no list', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 6)) raw.exec(m);
        raw.exec('PRAGMA user_version = 6');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('SELECT mode, list_source FROM sessions').get()).toEqual({ mode: 'spider', list_source: null });
        expect(db.prepare('SELECT COUNT(*) AS n FROM list_urls').get()).toEqual({ n: 0 });
        db.close();
    });

    it('upgrades a version 7 database to 8: content columns on pages', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 7)) raw.exec(m);
        raw.exec('PRAGMA user_version = 7');
        raw.close();
        const db = openDatabase(p);
        const cols = db.prepare('PRAGMA table_info(pages)').all().map((r) => r['name']);
        expect(cols).toEqual(expect.arrayContaining(['content_hash', 'content_minhash', 'lorem_ipsum']));
        db.close();
    });

    it('upgrades a version 8 database to 9: custom values on pages', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 8)) raw.exec(m);
        raw.exec('PRAGMA user_version = 8');
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA table_info(pages)').all().map((r) => r['name'])).toContain('custom_json');
        db.close();
    });

    it('upgrades a version 9 database to 10: social tags and uncrawlable links on pages', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 9)) raw.exec(m);
        raw.exec('PRAGMA user_version = 9');
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA table_info(pages)').all().map((r) => r['name'])).toEqual(expect.arrayContaining(['social_json', 'uncrawlable_json']));
        db.close();
    });

    it('upgrades a version 10 database to 11: hreflang entries and structured data on pages', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 10)) raw.exec(m);
        raw.exec('PRAGMA user_version = 10');
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA table_info(pages)').all().map((r) => r['name'])).toEqual(expect.arrayContaining(['hreflang_json', 'structured_json']));
        db.close();
    });

    it('upgrades a version 4 database to 5: image tables, and existing queue rows are not resources', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 4)) raw.exec(m);
        raw.exec('PRAGMA user_version = 4');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.exec(`INSERT INTO queue (session_id, id, unique_key, url, request_json, state, order_key)
                  VALUES (1, 1, 'https://a.test/', 'https://a.test/', '{}', 'pending', 1)`);
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('SELECT is_resource FROM queue').get()).toEqual({ is_resource: 0 });
        expect(db.prepare('SELECT COUNT(*) AS n FROM images').get()).toEqual({ n: 0 });
        expect(db.prepare('SELECT COUNT(*) AS n FROM page_images').get()).toEqual({ n: 0 });
        db.close();
    });

    it('upgrades a version 5 database to 6: sitemap tables and sessions.sitemaps_read_at', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        for (const m of MIGRATIONS.slice(0, 5)) raw.exec(m);
        raw.exec('PRAGMA user_version = 5');
        raw.exec(`INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
                  VALUES (1, 'https://a.test/', '{}', 'stopped', 0, 0)`);
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('SELECT sitemaps_read_at FROM sessions').get()).toEqual({ sitemaps_read_at: null });
        expect(db.prepare('SELECT COUNT(*) AS n FROM sitemaps').get()).toEqual({ n: 0 });
        expect(db.prepare('SELECT COUNT(*) AS n FROM sitemap_urls').get()).toEqual({ n: 0 });
        db.close();
    });

    it('migrates a version 1 database (to the current version), backfilling queue.order_key', () => {
        const p = tmpFile();
        const raw = new DatabaseSync(p);
        raw.exec(MIGRATIONS[0] as string);
        raw.exec('PRAGMA user_version = 1');
        raw.exec(
            `INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
             VALUES (1, 'https://a.test/', '{}', 'running', 0, 0)`,
        );
        raw.exec(
            `INSERT INTO queue (session_id, id, unique_key, url, request_json, state)
             VALUES (1, 7, 'k', 'https://a.test/', '{}', 'pending')`,
        );
        raw.close();
        const db = openDatabase(p);
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
        expect(db.prepare('SELECT order_key FROM queue').get()).toEqual({ order_key: 7 });
        db.close();
    });

    it('cascades session delete', () => {
        const db = openDatabase(':memory:');
        db.prepare(
            `INSERT INTO sessions (id, start_url, options_json, status, created_at, updated_at)
             VALUES (1, 'https://a.test/', '{}', 'running', 0, 0)`,
        ).run();
        db.prepare("INSERT INTO urls (session_id, id, url) VALUES (1, 1, 'https://a.test/')").run();
        db.prepare(
            "INSERT INTO pages (session_id, url_id, seq, fetch_status) VALUES (1, 1, 1, 'ok')",
        ).run();
        db.prepare("DELETE FROM sessions WHERE id = 1").run();
        expect(db.prepare('SELECT COUNT(*) AS n FROM urls').get()).toEqual({ n: 0 });
        expect(db.prepare('SELECT COUNT(*) AS n FROM pages').get()).toEqual({ n: 0 });
        db.close();
    });

    it.skipIf(process.platform === 'win32')('creates a new db dir 0700 and db file 0600', () => {
        const dir = join(tmpDir(), 'nested', 'mt');
        const path = join(dir, 'crawls.db');
        const db = openDatabase(path);
        db.close();
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(path).mode & 0o777).toBe(0o600);
    });

    it.skipIf(process.platform === 'win32')('does not change the mode of an existing db file or dir', () => {
        const dir = tmpDir();
        chmodSync(dir, 0o755);
        const path = join(dir, 'existing.db');
        new DatabaseSync(path).close();
        chmodSync(path, 0o644);
        openDatabase(path).close();
        expect(statSync(path).mode & 0o777).toBe(0o644);
        expect(statSync(dir).mode & 0o777).toBe(0o755);
    });
});
