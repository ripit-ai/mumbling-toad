import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrawlOptions, NewPage } from '../crawler/types.js';
import { openDatabase } from './db.js';
import { PageRepo } from './pages.js';
import { SessionRepo } from './sessions.js';
import { UrlRepo } from './urls.js';

function page(url: string, over: Partial<NewPage> = {}): NewPage {
    return {
        url,
        finalUrl: url,
        statusCode: 200,
        fetchStatus: 'ok',
        errorMessage: null,
        contentType: 'text/html',
        responseTimeMs: 10,
        crawlDepth: 0,
        title: 't',
        metaDescription: '',
        h1: '',
        wordCount: 5,
        canonical: '',
        metaRobots: '',
        xRobotsTag: '',
        isIndexable: true,
        indexabilityReasons: [],
        redirectUrl: null,
        redirectType: null,
        outlinksCount: 0,
        crawledAt: 1,
        ...over,
    };
}

describe('UrlRepo / PageRepo', () => {
    let db: DatabaseSync;
    let urls: UrlRepo;
    let pages: PageRepo;
    let sid: number;
    beforeEach(() => {
        db = openDatabase(':memory:');
        urls = new UrlRepo(db);
        pages = new PageRepo(db, urls);
        sid = new SessionRepo(db).create({
            startUrl: 'https://e.com',
            options: {} as CrawlOptions,
            appVersion: '1',
            crawleeVersion: '1',
        }).id;
    });

    it('interns consistently and distinguishes /a from /a/', () => {
        const a = urls.intern(sid, 'https://e.com/a');
        expect(urls.intern(sid, 'https://e.com/a')).toBe(a);
        expect(urls.intern(sid, 'https://e.com/a/')).not.toBe(a);
        expect(urls.urlOf(sid, a)).toBe('https://e.com/a');
        expect(urls.idOf(sid, 'https://e.com/a')).toBe(a);
        expect(urls.idOf(sid, 'https://e.com/zzz')).toBeUndefined();
    });

    it('upsert is idempotent and keeps seq', () => {
        const s1 = pages.upsert(sid, page('https://e.com/a'));
        const s2 = pages.upsert(sid, page('https://e.com/a', { title: 'new' }));
        expect(s2).toBe(s1);
        expect(pages.count(sid)).toBe(1);
        expect(pages.getByUrl(sid, 'https://e.com/a')?.title).toBe('new');
    });

    it('window returns the requested seq range', () => {
        for (let i = 1; i <= 20; i++) pages.upsert(sid, page(`https://e.com/${i}`));
        expect(pages.window(sid, 10, 5).map((p) => p.seq)).toEqual([11, 12, 13, 14, 15]);
    });

    it('iterate yields all rows in batches', () => {
        for (let i = 1; i <= 7; i++) pages.upsert(sid, page(`https://e.com/${i}`));
        const spy = vi.spyOn(db, 'prepare');
        const results: number[] = [];
        const orig = spy.getMockImplementation();
        let reads = 0;
        spy.mockImplementation((sql: string) => {
            const stmt = (orig ? orig(sql) : DatabaseSync_prepare(db, sql)) as ReturnType<DatabaseSync['prepare']>;
            const all = stmt.all.bind(stmt);
            stmt.all = ((...a: never[]) => {
                reads++;
                return all(...a);
            }) as typeof stmt.all;
            return stmt;
        });
        for (const p of pages.iterate(sid, 3)) results.push(p.seq);
        expect(results).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(reads).toBe(3);
    });

    it('countFetched excludes blocked-robots', () => {
        pages.upsert(sid, page('https://e.com/a'));
        pages.upsert(sid, page('https://e.com/b', { fetchStatus: 'blocked-robots', statusCode: null }));
        expect(pages.count(sid)).toBe(2);
        expect(pages.countFetched(sid)).toBe(1);
    });

    it('round-trips arrays, redirects and nulls', () => {
        pages.upsert(
            sid,
            page('https://e.com/a', {
                indexabilityReasons: ['noindex', 'canonical'],
                finalUrl: 'https://e.com/b',
                redirectUrl: 'https://e.com/b',
                redirectType: '301',
            }),
        );
        const p = pages.getByUrl(sid, 'https://e.com/a')!;
        expect(p.indexabilityReasons).toEqual(['noindex', 'canonical']);
        expect(p.finalUrl).toBe('https://e.com/b');
        expect(p.redirectUrl).toBe('https://e.com/b');
        expect(p.redirectType).toBe('301');
        expect(p.isIndexable).toBe(true);
        expect(p.inlinksCount).toBeNull();
    });

    it('clearSession only clears that session', () => {
        const other = new SessionRepo(db).create({
            startUrl: 'https://o.com',
            options: {} as CrawlOptions,
            appVersion: '1',
            crawleeVersion: '1',
        }).id;
        pages.upsert(sid, page('https://e.com/a'));
        pages.upsert(other, page('https://o.com/a'));
        db.prepare(
            "INSERT INTO queue (session_id,id,unique_key,url,request_json,state) VALUES (?,1,'k','u','{}','pending')",
        ).run(sid);
        pages.clearSession(sid);
        for (const t of ['pages', 'urls', 'links', 'queue', 'redirect_chains']) {
            const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE session_id = ?`).get(sid) as { n: number };
            expect(n.n).toBe(0);
        }
        expect(pages.count(other)).toBe(1);
        expect(pages.getByUrl(other, 'https://o.com/a')).toBeDefined();
        // cache cleared: re-interning works
        expect(urls.intern(sid, 'https://e.com/a')).toBeGreaterThan(0);
    });
});

function DatabaseSync_prepare(db: DatabaseSync, sql: string) {
    return Object.getPrototypeOf(db).prepare.call(db, sql) as ReturnType<DatabaseSync['prepare']>;
}
