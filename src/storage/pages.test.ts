import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_AUDIT_FIELDS, type CrawlOptions, type NewPage } from '../crawler/types.js';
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
        screenshotPath: null,
        ...NO_AUDIT_FIELDS,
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

    it('round-trips a render-error page with a javascript redirect and a screenshot path', () => {
        const p = page('https://a.test/js', {
            fetchStatus: 'render-error',
            redirectType: 'javascript',
            redirectUrl: 'https://a.test/next',
            screenshotPath: 'crawls.screenshots/1/ab.png',
        });
        pages.upsert(sid, p);
        expect(pages.window(sid, 0, 10)[0]).toMatchObject({
            fetchStatus: 'render-error',
            redirectType: 'javascript',
            screenshotPath: 'crawls.screenshots/1/ab.png',
        });
    });

    it('reads a page without a screenshot as null', () => {
        pages.upsert(sid, page('https://a.test/plain'));
        expect(pages.window(sid, 0, 10)[0]?.screenshotPath).toBeNull();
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
        db.prepare("INSERT INTO page_issues (session_id,url_id,issue_id,source) VALUES (?,1,'x','test')").run(sid);
        pages.clearSession(sid);
        for (const t of ['pages', 'urls', 'links', 'queue', 'redirect_chains', 'page_issues']) {
            const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE session_id = ?`).get(sid) as { n: number };
            expect(n.n).toBe(0);
        }
        expect(pages.count(other)).toBe(1);
        expect(pages.getByUrl(other, 'https://o.com/a')).toBeDefined();
        // cache cleared: re-interning works
        expect(urls.intern(sid, 'https://e.com/a')).toBeGreaterThan(0);
    });

    it('round-trips every audit field, including nulls', () => {
        const set = {
            noindex: true, nofollow: false, none: false, noarchive: false, nosnippet: false, noimageindex: false,
            notranslate: false, maxSnippet: 50, maxImagePreview: 'large', maxVideoPreview: null, unavailableAfter: null,
        };
        const audit = {
            titleCount: 2, metaDescriptionCount: 0, h1Count: 2, h1Second: 'B', h2Count: 1, h2: '', firstHeadingLevel: 2,
            titleOutsideHead: true, metaDescriptionOutsideHead: false, canonicalOutsideHead: false,
            canonicals: ['/a', 'https://e.com/b'], canonicalHeader: 'https://e.com/h',
            directives: { all: set, googlebot: { ...set, noindex: false, nofollow: true } },
            security: { hsts: true, csp: false, xContentTypeOptions: true, xFrameOptions: false, referrerPolicy: false },
            mixedContent: { count: 25, urls: ['http://x/1'] },
            insecureFormCount: 1, unsafeBlankCount: 0, protocolRelativeCount: 3,
        };
        pages.upsert(sid, page('https://e.com/a', audit));
        pages.upsert(sid, page('https://e.com/b', NO_AUDIT_FIELDS));
        expect(pages.getByUrl(sid, 'https://e.com/a')).toMatchObject({ ...audit, linkScore: null });
        expect(pages.getByUrl(sid, 'https://e.com/b')).toMatchObject({ ...NO_AUDIT_FIELDS, linkScore: null });
    });

    it('a re-crawl keeps the link score', () => {
        pages.upsert(sid, page('https://e.com/a'));
        db.prepare('UPDATE pages SET link_score = 0.5 WHERE session_id = ?').run(sid);
        pages.upsert(sid, page('https://e.com/a', { title: 'again' }));
        expect(pages.getByUrl(sid, 'https://e.com/a')).toMatchObject({ title: 'again', linkScore: 0.5 });
    });

    it('upsertPage reports whether the row was inserted or updated', () => {
        expect(pages.upsertPage(sid, page('https://e.com/a'))).toEqual({ seq: 1, inserted: true });
        expect(pages.upsertPage(sid, page('https://e.com/b'))).toEqual({ seq: 2, inserted: true });
        expect(pages.upsertPage(sid, page('https://e.com/a', { title: 'again' }))).toEqual({ seq: 1, inserted: false });
        expect(pages.upsert(sid, page('https://e.com/c'))).toBe(3);
        expect(pages.count(sid)).toBe(3);
    });

    it('insertPageIfAbsent inserts a new row but never overwrites an existing one', () => {
        expect(pages.insertPageIfAbsent(sid, page('https://e.com/a'))).toBe(true);
        const blocked = page('https://e.com/a', { fetchStatus: 'blocked-robots', statusCode: null });
        expect(pages.insertPageIfAbsent(sid, blocked)).toBe(false);
        expect(pages.window(sid, 0, 10)[0]!.fetchStatus).toBe('ok');
        expect(pages.insertPageIfAbsent(sid, page('https://e.com/b', { fetchStatus: 'blocked-robots' }))).toBe(true);
        expect(pages.count(sid)).toBe(2);
    });

    it('keeps seq contiguous 1..N per session across re-crawls, rollbacks and clearSession', () => {
        const seqs = () =>
            (db.prepare('SELECT seq FROM pages WHERE session_id = ? ORDER BY seq').all(sid) as { seq: number }[]).map(
                (r) => r.seq,
            );
        for (const p of ['a', 'b', 'c']) pages.upsert(sid, page(`https://e.com/${p}`));
        pages.upsert(sid, page('https://e.com/b', { title: 're-crawled' }));
        db.exec('BEGIN');
        pages.upsert(sid, page('https://e.com/rolled-back'));
        db.exec('ROLLBACK');
        urls.clearCache();
        pages.upsert(sid, page('https://e.com/d'));
        expect(seqs()).toEqual([1, 2, 3, 4]);
        pages.clearSession(sid);
        pages.upsert(sid, page('https://e.com/z'));
        expect(seqs()).toEqual([1]);
    });

    it('window seeks by seq instead of scanning an OFFSET', () => {
        for (let i = 0; i < 20; i++) pages.upsert(sid, page(`https://e.com/${i}`));
        expect(pages.window(sid, 15, 3).map((p) => p.seq)).toEqual([16, 17, 18]);
        expect(pages.window(sid, 19, 5).map((p) => p.seq)).toEqual([20]);
        expect(pages.window(sid, 20, 5)).toEqual([]);
        const plan = pages.explainWindow();
        expect(plan).toMatch(/pages_session_seq \(session_id=\? AND seq>\?\)/);
        expect(plan).not.toMatch(/SUBQUERY/);
    });
});

function DatabaseSync_prepare(db: DatabaseSync, sql: string) {
    return Object.getPrototypeOf(db).prepare.call(db, sql) as ReturnType<DatabaseSync['prepare']>;
}
