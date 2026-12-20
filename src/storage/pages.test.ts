import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_AUDIT_FIELDS, type CrawlOptions, type NewPage } from '../crawler/types.js';
import { openDatabase } from './db.js';
import { buildWhere, type SortKey } from './page-query.js';
import { ImageRepo } from './images.js';
import { SitemapRepo } from './sitemaps.js';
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
        ttfbMs: null,
        htmlBytes: null,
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
        custom: null,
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

    it('sorts by HTML size, largest first', () => {
        pages.upsert(sid, page('https://a.test/s', { htmlBytes: 10 }));
        pages.upsert(sid, page('https://a.test/l', { htmlBytes: 9_000 }));
        pages.upsert(sid, page('https://a.test/none'));
        expect(pages.window(sid, 0, 10, { sort: 'htmlBytes', dir: 'desc' }).map((p) => p.htmlBytes)).toEqual([9_000, 10, null]);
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

    it('round-trips TTFB and HTML size, and a re-crawl without them clears both', () => {
        pages.upsert(sid, page('https://a.test/', { ttfbMs: 120, htmlBytes: 4096 }));
        expect(pages.window(sid, 0, 10)[0]).toMatchObject({ ttfbMs: 120, htmlBytes: 4096 });
        pages.upsert(sid, page('https://a.test/'));
        expect(pages.window(sid, 0, 10)[0]).toMatchObject({ ttfbMs: null, htmlBytes: null });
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

    it('filters by status class, no response, indexability and html, combined', () => {
        pages.upsert(sid, page('https://e.com/ok'));
        pages.upsert(sid, page('https://e.com/moved', { statusCode: 301, isIndexable: false, redirectUrl: 'https://e.com/ok' }));
        pages.upsert(sid, page('https://e.com/gone', { statusCode: 404, isIndexable: false }));
        pages.upsert(sid, page('https://e.com/down', { statusCode: 503, isIndexable: false }));
        pages.upsert(
            sid,
            page('https://e.com/err', { statusCode: null, fetchStatus: 'network-error', contentType: '', isIndexable: false }),
        );
        pages.upsert(sid, page('https://e.com/a.pdf', { fetchStatus: 'non-html', contentType: 'application/pdf' }));
        expect(pages.count(sid, { statusClass: '4xx' })).toBe(1);
        expect(pages.count(sid, { statusClass: '5xx' })).toBe(1);
        expect(pages.count(sid, { statusClass: '3xx' })).toBe(1);
        expect(pages.count(sid, { statusClass: '2xx' })).toBe(2);
        expect(pages.count(sid, { statusClass: 'none' })).toBe(1);
        expect(pages.count(sid, { html: false })).toBe(1);
        expect(pages.count(sid, { statusClass: '2xx', html: true })).toBe(1);
        expect(pages.count(sid, { indexable: false })).toBe(4);
        expect(pages.count(sid, { indexable: true })).toBe(2);
        expect(pages.window(sid, 0, 10, { statusClass: 'none' }).map((p) => p.url)).toEqual(['https://e.com/err']);
    });

    it('searches url or title case-insensitively and matches % _ \\ literally', () => {
        pages.upsert(sid, page('https://e.com/1', { title: '100% Cotton' }));
        pages.upsert(sid, page('https://e.com/2', { title: 'a_b' }));
        pages.upsert(sid, page('https://e.com/3', { title: 'C:\\dir' }));
        pages.upsert(sid, page('https://e.com/4', { title: 'plain' }));
        expect(pages.count(sid, { search: '%' })).toBe(1);
        expect(pages.window(sid, 0, 10, { search: '%' }).map((p) => p.title)).toEqual(['100% Cotton']);
        expect(pages.count(sid, { search: '_' })).toBe(1);
        expect(pages.count(sid, { search: '\\' })).toBe(1);
        expect(() => pages.count(sid, { search: "'" })).not.toThrow();
        expect(pages.count(sid, { search: "'" })).toBe(0);
        expect(pages.window(sid, 0, 10, { search: '"; DROP TABLE pages; --' })).toEqual([]);
        expect(pages.count(sid, { search: 'COTTON' })).toBe(1);
        expect(pages.count(sid, { search: 'e.com/3' })).toBe(1);
        expect(pages.count(sid, { search: '  ' })).toBe(4);
        expect(pages.count(sid, { search: '' })).toBe(4);
    });

    it('filters by issue id', () => {
        pages.upsert(sid, page('https://e.com/a', { title: '' }));
        pages.upsert(sid, page('https://e.com/b'));
        expect(pages.count(sid, { issueId: 'title-missing' })).toBe(1);
        expect(pages.window(sid, 0, 10, { issueId: 'title-missing' }).map((p) => p.url)).toEqual(['https://e.com/a']);
    });

    it('counts the sitemaps that list each page, and sorts by it', () => {
        for (const p of ['a', 'b', 'c']) pages.upsert(sid, page(`https://e.com/${p}`));
        const sitemaps = new SitemapRepo(db, urls);
        sitemaps.addUrls(sid, 'https://e.com/s1.xml', ['https://e.com/b', 'https://e.com/c']);
        sitemaps.addUrls(sid, 'https://e.com/s2.xml', ['https://e.com/c']);
        expect(pages.window(sid, 0, 10).map((p) => p.inSitemap)).toEqual([0, 1, 2]);
        expect(pages.getByUrl(sid, 'https://e.com/c')!.inSitemap).toBe(2);
        expect(pages.window(sid, 0, 10, { sort: 'inSitemap', dir: 'desc' }).map((p) => p.url)).toEqual([
            'https://e.com/c', 'https://e.com/b', 'https://e.com/a',
        ]);
    });

    it('filters by an image the pages show', () => {
        for (const p of ['a', 'b', 'c']) pages.upsert(sid, page(`https://e.com/${p}`));
        const img = (url: string) => ({ url, alt: null, hasWidth: false, hasHeight: false, position: 0 });
        new ImageRepo(db, urls).replaceForPage(sid, 'https://e.com/a', [img('https://e.com/x.png')]);
        new ImageRepo(db, urls).replaceForPage(sid, 'https://e.com/c', [img('https://e.com/x.png'), img('https://e.com/y.png')]);
        const q = { imageUrl: 'https://e.com/x.png' };
        expect(pages.count(sid, q)).toBe(2);
        expect(pages.window(sid, 0, 10, q).map((p) => p.url)).toEqual(['https://e.com/a', 'https://e.com/c']);
        expect(pages.count(sid, { imageUrl: 'https://e.com/unknown.png' })).toBe(0);
    });

    it('windows the image list from any offset', () => {
        const images = new ImageRepo(db, urls);
        const srcs = Array.from({ length: 5 }, (_, i) => `https://e.com/i${i}.png`);
        images.replaceForPage(sid, 'https://e.com/p', srcs.map((url, position) => ({ url, alt: 'x', hasWidth: true, hasHeight: true, position })));
        expect(images.window(sid, 2, 2).map((r) => r.url)).toEqual(srcs.slice(2, 4));
        expect(images.window(sid, 5, 2)).toEqual([]);
    });

    it('sorts with seq as a stable tiebreaker, both directions, and pages by row index', () => {
        for (const [i, t] of ['b', 'a', 'b', 'c', 'a'].entries()) pages.upsert(sid, page(`https://e.com/${i}`, { title: t }));
        expect(pages.window(sid, 0, 10, { sort: 'title' }).map((p) => p.seq)).toEqual([2, 5, 1, 3, 4]);
        expect(pages.window(sid, 0, 10, { sort: 'title', dir: 'desc' }).map((p) => p.seq)).toEqual([4, 1, 3, 2, 5]);
        expect(pages.window(sid, 2, 2, { sort: 'title' }).map((p) => p.seq)).toEqual([1, 3]);
        expect(pages.window(sid, 0, 10, { sort: 'seq', dir: 'desc' }).map((p) => p.seq)).toEqual([5, 4, 3, 2, 1]);
    });

    it('rejects an unknown sort key', () => {
        pages.upsert(sid, page('https://e.com/a'));
        expect(() => pages.window(sid, 0, 1, { sort: 'x; DROP' as SortKey })).toThrow(/unknown sort key/);
        expect(() => pages.window(sid, 0, 1, { sort: 'toString' as SortKey })).toThrow(/unknown sort key/);
    });

    it('iterates a filtered query across batches', () => {
        for (let i = 1; i <= 12; i++) pages.upsert(sid, page(`https://e.com/${i}`, { statusCode: i % 2 === 0 ? 404 : 200 }));
        const rows = [...pages.iterate(sid, 4, { statusClass: '4xx' })];
        expect(rows).toHaveLength(6);
        expect(rows.map((p) => p.seq)).toEqual([2, 4, 6, 8, 10, 12]);
    });

    it('iterate returns each row exactly once, in sort order, when rows are written between batches', () => {
        for (const [i, t] of ['d', 'b', 'f', 'a', 'e', 'c'].entries()) pages.upsert(sid, page(`https://e.com/${i}`, { title: t }));
        const expected = pages.window(sid, 0, 100, { sort: 'title' }).map((p) => p.seq);
        const it = pages.iterate(sid, 2, { sort: 'title' });
        const seen: number[] = [];
        let r = it.next();
        while (!r.done) {
            seen.push(r.value.seq);
            if (seen.length === 1) {
                // New rows that sort first, and an update that moves a not-yet-read row, between batches.
                pages.upsert(sid, page('https://e.com/new1', { title: '0' }));
                pages.upsert(sid, page('https://e.com/new2', { title: '1' }));
                pages.upsert(sid, page('https://e.com/5', { title: '00' }));
            }
            r = it.next();
        }
        expect(seen).toEqual(expected);
        expect(new Set(seen).size).toBe(seen.length);
    });

    it('strips NUL from the search and caps it at 500 characters', () => {
        pages.upsert(sid, page('https://e.com/1', { title: 'abc' }));
        pages.upsert(sid, page('https://e.com/2', { title: 'ab' }));
        pages.upsert(sid, page('https://e.com/3', { title: 'x'.repeat(600) }));
        expect(pages.count(sid, { search: 'ab\0c' })).toBe(1);
        expect(pages.count(sid, { search: '\0' })).toBe(3);
        expect(pages.count(sid, { search: 'x'.repeat(500) + 'nope' })).toBe(1);
        expect(() => pages.count(sid, { search: 'y'.repeat(100_000) })).not.toThrow();
        expect(pages.window(sid, 0, 10, { search: 'y'.repeat(100_000) })).toEqual([]);
    });

    it('count validates the sort key and ignores a valid sort', () => {
        pages.upsert(sid, page('https://e.com/a'));
        expect(() => pages.count(sid, { sort: 'x; DROP' as SortKey })).toThrow(/unknown sort key/);
        const prepare = vi.spyOn(db, 'prepare');
        expect(pages.count(sid, { sort: 'title', dir: 'desc' })).toBe(1);
        expect(prepare.mock.calls.map(([sql]) => sql)).toEqual(['SELECT COUNT(*) AS n FROM pages WHERE session_id = ?']);
    });

    it('drives the issue filter from the (session_id, issue_id) index', () => {
        const where = buildWhere(sid, { issueId: 'title-missing' });
        const plan = (
            db.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM pages p WHERE ${where.sql}`).all(...where.params) as {
                detail: string;
            }[]
        )
            .map((r) => r.detail)
            .join('\n');
        expect(plan).toMatch(/page_issues_session_issue/);
    });

    it('window seeks by seq instead of scanning an OFFSET', () => {
        for (let i = 0; i < 20; i++) pages.upsert(sid, page(`https://e.com/${i}`));
        expect(pages.window(sid, 15, 3).map((p) => p.seq)).toEqual([16, 17, 18]);
        expect(pages.window(sid, 19, 5).map((p) => p.seq)).toEqual([20]);
        expect(pages.window(sid, 20, 5)).toEqual([]);
        const plan = pages.explainWindow();
        expect(plan).toMatch(/pages_session_seq \(session_id=\? AND seq>\?\)/);
        // The one subquery allowed: the Sitemap column's per-row primary-key lookup.
        const rest = plan.replace(/CORRELATED SCALAR SUBQUERY \d+\nSEARCH su USING PRIMARY KEY \(session_id=\? AND url_id=\?\)/, '');
        expect(rest).not.toMatch(/SUBQUERY|SCAN/);
    });
});

function DatabaseSync_prepare(db: DatabaseSync, sql: string) {
    return Object.getPrototypeOf(db).prepare.call(db, sql) as ReturnType<DatabaseSync['prepare']>;
}
