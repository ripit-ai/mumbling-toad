import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase, SchemaError } from './db.js';
import { tmpDir, tmpFile } from './test-helpers.js';

describe('openDatabase', () => {
    it('creates schema at version 1 with WAL', () => {
        const db = openDatabase(tmpFile());
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
        expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
        const tables = db
            .prepare("select name from sqlite_master where type='table' order by name")
            .all()
            .map((r) => r['name']);
        expect(tables).toEqual(
            expect.arrayContaining(['links', 'pages', 'queue', 'redirect_chains', 'sessions', 'urls']),
        );
        db.close();
    });

    it('supports in-memory databases', () => {
        const db = openDatabase(':memory:');
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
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
        raw.exec('PRAGMA user_version = 99');
        raw.close();
        expect(() => openDatabase(p)).toThrow(SchemaError);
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

    it('refuses non-sqlite file', () => {
        const p = tmpFile();
        writeFileSync(p, 'hello'.repeat(100));
        expect(() => openDatabase(p)).toThrow(SchemaError);
        expect(() => openDatabase(p)).toThrow(/is not a MumblingToad database/);
        expect(readFileSync(p, 'utf8')).toBe('hello'.repeat(100));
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
});
