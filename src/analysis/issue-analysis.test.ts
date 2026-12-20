import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_AUDIT_FIELDS, type FetchStatus, type NewPage } from '../crawler/types.js';
import type { ImageInput } from '../storage/images.js';
import type { LinkInput } from '../storage/links.js';
import type { SitemapRecord } from '../storage/sitemaps.js';
import { Store } from '../storage/store.js';
import { tmpFile } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import type { AnalysisContext } from './index.js';
import { inlinkCounts } from './inlink-counts.js';
import { assertAnalysisScope, issuesAnalysis, LIST_MODE_SKIPPED_ISSUES, writeAnalysisHits } from './issue-analysis.js';
import { runPageChecks } from './issues/registry.js';
import type { AnalysisHit } from './issues/types.js';
import { redirectChains } from './redirect-chains.js';
import { HREFLANG_SQL } from './issues/hreflang-hits.js';
import { minhash, signatureToBlob } from '../crawler/minhash.js';

const E = 'https://e.com';
const u = (p: string) => `${E}${p}`;

function link(toUrl: string, over: Partial<LinkInput> = {}): LinkInput {
    return { toUrl, type: 'hyperlink', anchor: '', rel: '', nofollow: false, isInternal: true, position: 0, ...over };
}

describe('issues analysis', () => {
    let store: Store;
    let sid: number;

    beforeEach(() => {
        store = Store.open(tmpFile());
        sid = makeSession(store, `${E}/`);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        store.close();
    });

    const page = (path: string, over: Partial<NewPage> = {}) => store.pages.upsert(sid, makeNewPage(u(path), over));
    const hop = (from: string, to: string) =>
        page(from, { statusCode: 301, fetchStatus: 'redirect', redirectUrl: u(to), redirectType: '301' });

    /** Runs the analyses the issues analysis depends on, then it; returns its progress reports. */
    const run = async () => {
        const pct: number[] = [];
        const ctx: AnalysisContext = { store, sessionId: sid, progress: (p) => pct.push(p) };
        await redirectChains.run({ ...ctx, progress: () => {} });
        await inlinkCounts.run({ ...ctx, progress: () => {} });
        await issuesAnalysis.run(ctx);
        return pct;
    };

    /** The issue rows of `path`, as `issue_id → detail`. */
    const issuesOf = (path: string): Record<string, string | null> =>
        Object.fromEntries(
            (store.db
                .prepare(
                    `SELECT i.issue_id, i.detail FROM page_issues i
                     JOIN urls u ON u.session_id = i.session_id AND u.id = i.url_id
                     WHERE i.session_id = ? AND u.url = ?`,
                )
                .all(sid, u(path)) as { issue_id: string; detail: string | null }[]).map((r) => [r.issue_id, r.detail]),
        );
    const allRows = () =>
        store.db
            .prepare('SELECT url_id, issue_id, source, detail FROM page_issues WHERE session_id = ? ORDER BY url_id, issue_id')
            .all(sid);

    it('has the issues id and label', () => {
        expect(issuesAnalysis).toMatchObject({ id: 'issues', label: 'Issues' });
    });

    it('flags exact and near duplicate content from stored hashes and signatures', async () => {
        const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
        const sig = (text: string) => signatureToBlob(minhash(text)!);
        const base = words.join(' ');
        const near = words.map((w, i) => (i === 200 ? 'changed' : w)).join(' ');
        page('/a', { contentHash: 'h1', contentMinhash: sig(base) });
        page('/b', { contentHash: 'h1', contentMinhash: sig(base) });
        page('/c', { contentHash: 'h2', contentMinhash: sig(near) });
        page('/d', { contentHash: 'h3', contentMinhash: sig(words.map((w) => `${w}x`).join(' ')) });
        page('/e', { contentHash: 'h1', contentMinhash: sig(base), isIndexable: false });
        await run();
        expect(issuesOf('/a')['content-exact-duplicate']).toBe('2 pages');
        expect(issuesOf('/b')['content-exact-duplicate']).toBe('2 pages');
        expect(issuesOf('/c')).not.toHaveProperty('content-exact-duplicate');
        expect(issuesOf('/e')).not.toHaveProperty('content-exact-duplicate');
        expect(issuesOf('/c')['content-near-duplicate']).toMatch(/^similar to 2 pages \(up to 9\d%\)$/);
        expect(issuesOf('/a')['content-near-duplicate']).toMatch(/^similar to 2 pages/);
        expect(issuesOf('/d')).not.toHaveProperty('content-near-duplicate');
    });

    it('flags duplicates among indexable OK pages only, normalized', async () => {
        page('/a', { title: 'Shoes  Sale' });
        page('/b', { title: 'shoes sale' });
        page('/c', { title: 'Shoes Sale', isIndexable: false });
        page('/d', { title: 'Other', fetchStatus: 'http-error', statusCode: 404 });
        page('/e', { title: 'Other' });
        const pct = await run();
        expect(issuesOf('/a')['title-duplicate']).toBe('2 pages');
        expect(issuesOf('/b')['title-duplicate']).toBe('2 pages');
        expect(issuesOf('/c')).not.toHaveProperty('title-duplicate');
        expect(issuesOf('/d')).not.toHaveProperty('title-duplicate');
        expect(issuesOf('/e')).not.toHaveProperty('title-duplicate');
        // Empty descriptions and H1s are not duplicates of each other.
        expect(issuesOf('/a')).not.toHaveProperty('description-duplicate');
        expect(issuesOf('/a')).not.toHaveProperty('h1-duplicate');
        expect(pct.at(-1)).toBe(100);
        expect(pct).toEqual([...pct].sort((x, y) => x - y));
    });

    it('flags description, H1 and H2 duplicates', async () => {
        page('/a', { metaDescription: 'D', h1: 'H', h2: 'Sub' });
        page('/b', { metaDescription: 'd ', h1: ' h', h2: 'sub' });
        page('/c', { metaDescription: 'd', h1: 'x', h2: null });
        await run();
        expect(issuesOf('/a')).toMatchObject({ 'description-duplicate': '3 pages', 'h1-duplicate': '2 pages', 'h2-duplicate': '2 pages' });
        expect(issuesOf('/c')).toMatchObject({ 'description-duplicate': '3 pages' });
        expect(issuesOf('/c')).not.toHaveProperty('h2-duplicate');
    });

    it('flags pages by the images they show: alt text, dimensions, broken and heavy images', async () => {
        page('/');
        page('/clean');
        page('/none');
        const img = (url: string, over: Partial<ImageInput> = {}): ImageInput => ({
            url: u(url), alt: 'A picture', hasWidth: true, hasHeight: true, position: 0, ...over,
        });
        const fetched = (url: string, statusCode: number | null, sizeBytes: number | null, fetchStatus: FetchStatus = 'non-html') =>
            store.images.upsertResource(sid, {
                url: u(url), statusCode, fetchStatus, errorMessage: null, contentType: 'image/png', sizeBytes,
                responseTimeMs: 1, redirectUrl: null, crawledAt: 1,
            });
        store.images.replaceForPage(sid, u('/'), [
            img('/no-alt.png', { alt: null }),
            img('/no-alt2.png', { alt: null }),
            img('/empty.png', { alt: '' }),
            img('/long.png', { alt: 'x'.repeat(101) }),
            img('/nodims.png', { hasHeight: false }),
            img('/404.png'),
            img('/gone.png'),
            img('/heavy.png'),
            img('/redirect.png'),
        ]);
        store.images.replaceForPage(sid, u('/clean'), [img('/ok.png'), img('/limit.png', { alt: 'x'.repeat(100) })]);
        fetched('/404.png', 404, 10, 'http-error');
        fetched('/gone.png', null, null, 'network-error');
        fetched('/heavy.png', 200, 100 * 1024 + 1);
        fetched('/ok.png', 200, 100 * 1024);
        fetched('/redirect.png', 301, null, 'redirect');
        await run();
        expect(issuesOf('/')).toMatchObject({
            'images-missing-alt': '2 images',
            'images-empty-alt': '1 image',
            'images-long-alt': '1 image',
            'images-missing-size-attributes': '1 image',
            'images-broken': '2 images',
            'images-over-100kb': '1 image',
        });
        for (const path of ['/clean', '/none']) {
            expect(Object.keys(issuesOf(path)).filter((id) => id.startsWith('images-'))).toEqual([]);
        }
    });

    it('flags sitemap mismatches on the crawled pages', async () => {
        page('/');
        page('/linked');
        page('/orphan');
        page('/unlisted');
        page('/noindex', { isIndexable: false, indexabilityReasons: ['noindex'] });
        page('/gone', { statusCode: 404, fetchStatus: 'http-error' });
        hop('/moved', '/linked');
        page('/twice');
        store.links.replaceFrom(sid, u('/'), ['/linked', '/unlisted', '/noindex', '/twice', '/moved'].map((p) => link(u(p))));
        const sm = (url: string, over: Partial<SitemapRecord> = {}) =>
            store.sitemaps.upsert(sid, {
                url: u(url), statusCode: 200, fetchStatus: 'non-html', errorMessage: null, urlCount: 1, sizeBytes: 10, isIndex: false,
                parentUrl: null, overLimit: false, fetchedAt: 1, ...over,
            });
        sm('/a.xml');
        sm('/b.xml', { overLimit: true });
        sm('/c.xml', { overLimit: true });
        store.sitemaps.addUrls(sid, u('/a.xml'), ['/', '/linked', '/orphan', '/noindex', '/gone', '/moved', '/twice', '/not-crawled'].map(u));
        store.sitemaps.addUrls(sid, u('/b.xml'), [u('/twice')]);
        await run();
        const sitemapIssues = (path: string) =>
            Object.fromEntries(Object.entries(issuesOf(path)).filter(([id]) => id.startsWith('sitemap-')));
        expect(sitemapIssues('/orphan')).toEqual({ 'sitemap-orphan': null });
        expect(sitemapIssues('/unlisted')).toEqual({ 'sitemap-missing': null });
        expect(sitemapIssues('/noindex')).toEqual({ 'sitemap-non-indexable': null });
        expect(sitemapIssues('/gone')).toEqual({ 'sitemap-orphan': null, 'sitemap-non-200': '404' });
        expect(sitemapIssues('/moved')).toEqual({ 'sitemap-non-200': '301' });
        expect(sitemapIssues('/twice')).toEqual({ 'sitemap-multiple': '2 sitemaps' });
        expect(sitemapIssues('/linked')).toEqual({});
        // The start page is never an orphan; the site-level oversize issue is reported on it.
        expect(sitemapIssues('/')).toEqual({ 'sitemap-too-large': '2 sitemaps' });
    });

    it('does not flag pages missing from the sitemaps when no sitemap was read', async () => {
        page('/');
        page('/a');
        store.links.replaceFrom(sid, u('/'), [link(u('/a'))]);
        store.sitemaps.upsert(sid, {
            url: u('/sitemap.xml'), statusCode: 500, fetchStatus: 'http-error', errorMessage: null, urlCount: 0, sizeBytes: 0,
            isIndex: false, parentUrl: null, overLimit: false, fetchedAt: 1,
        });
        await run();
        expect(Object.keys(issuesOf('/a')).filter((id) => id.startsWith('sitemap-'))).toEqual([]);
    });

    it('flags source pages linking to broken and redirecting URLs', async () => {
        page('/');
        page('/404', { statusCode: 404, fetchStatus: 'http-error' });
        page('/500', { statusCode: 500, fetchStatus: 'http-error' });
        hop('/r', '/ok');
        page('/ok');
        page('/ext-source');
        store.links.replaceFrom(sid, u('/'), [
            link(u('/404'), { position: 0 }),
            link(u('/404'), { position: 1 }),
            link(u('/500')),
            link(u('/r')),
            link(u('/ok')),
        ]);
        // External and non-hyperlink edges are ignored.
        store.links.replaceFrom(sid, u('/ext-source'), [
            link(u('/404'), { isInternal: false }),
            link(u('/r'), { type: 'canonical' }),
        ]);
        await run();
        expect(issuesOf('/')).toMatchObject({ 'links-to-broken': '2 broken targets', 'links-to-redirect': '1 redirecting target' });
        expect(issuesOf('/ext-source')).not.toHaveProperty('links-to-broken');
        expect(issuesOf('/ext-source')).not.toHaveProperty('links-to-redirect');
        expect(issuesOf('/ok')).not.toHaveProperty('links-to-broken');
    });

    it('flags chains, loops and redirects to non-indexable pages on the chain start', async () => {
        hop('/a', '/b');
        hop('/b', '/c');
        page('/c');
        hop('/x', '/y');
        hop('/y', '/x');
        hop('/n', '/noindexed');
        page('/noindexed', { isIndexable: false });
        hop('/m', '/uncrawled');
        await run();
        expect(issuesOf('/a')['response-redirect-chain']).toBe('2 hops');
        expect(issuesOf('/b')).not.toHaveProperty('response-redirect-chain');
        expect(issuesOf('/a')).not.toHaveProperty('response-redirect-non-indexable');
        expect(issuesOf('/x')).toHaveProperty('response-redirect-loop', null);
        expect(issuesOf('/y')).not.toHaveProperty('response-redirect-loop');
        expect(issuesOf('/x')).not.toHaveProperty('response-redirect-chain');
        expect(issuesOf('/n')['response-redirect-non-indexable']).toBe(u('/noindexed'));
        expect(issuesOf('/n')).not.toHaveProperty('response-redirect-chain');
        expect(issuesOf('/m')).not.toHaveProperty('response-redirect-non-indexable');
    });

    it('flags canonical targets that are non-indexable, chained or unlinked, on the source page', async () => {
        for (const p of ['/', '/a', '/b', '/c', '/d', '/e', '/f', '/self']) page(p);
        page('/t404', { statusCode: 404, fetchStatus: 'http-error' });
        const canonical = (to: string) => link(u(to), { type: 'canonical' });
        // Hyperlinks to every target but /f, so only /e's canonical is unlinked.
        store.links.replaceFrom(sid, u('/'), ['/t404', '/c', '/d', '/self'].map((t, position) => link(u(t), { position })));
        store.links.replaceFrom(sid, u('/a'), [canonical('/t404')]);
        store.links.replaceFrom(sid, u('/b'), [canonical('/c')]);
        store.links.replaceFrom(sid, u('/c'), [canonical('/d')]);
        store.links.replaceFrom(sid, u('/e'), [canonical('/f')]);
        store.links.replaceFrom(sid, u('/self'), [canonical('/self')]);
        await run();
        expect(issuesOf('/a')['canonical-target-non-indexable']).toBe(u('/t404'));
        expect(issuesOf('/a')).not.toHaveProperty('canonical-chain');
        expect(issuesOf('/a')).not.toHaveProperty('canonical-unlinked');
        expect(issuesOf('/b')['canonical-chain']).toBe(u('/c'));
        expect(issuesOf('/b')).not.toHaveProperty('canonical-target-non-indexable');
        expect(issuesOf('/b')).not.toHaveProperty('canonical-unlinked');
        expect(issuesOf('/c')).not.toHaveProperty('canonical-chain');
        expect(issuesOf('/e')['canonical-unlinked']).toBe(u('/f'));
        expect(issuesOf('/e')).not.toHaveProperty('canonical-chain');
        expect(issuesOf('/e')).not.toHaveProperty('canonical-target-non-indexable');
        for (const id of ['canonical-target-non-indexable', 'canonical-chain', 'canonical-unlinked']) {
            expect(issuesOf('/self')).not.toHaveProperty(id);
        }
    });

    it('flags hreflang alternates that are not OK, give no return link, are noindex or canonicalised', async () => {
        for (const path of ['/en', '/fr', '/de', '/es', '/it', '/canon']) page(path);
        hop('/moved', '/fr');
        page('/gone', { statusCode: 404, fetchStatus: 'http-error' });
        page('/noindex', { isIndexable: false, indexabilityReasons: ['noindex'] });
        const alt = (to: string, code: string, position: number) => link(u(to), { type: 'hreflang', anchor: code, rel: 'html', position });
        // /en lists itself, /fr (returns), /de (no return), /moved (redirect), /gone (404), /noindex, /es (canonicalised), and an uncrawled URL.
        store.links.replaceFrom(sid, u('/en'), [
            alt('/en', 'en', 0), alt('/fr', 'fr', 1), alt('/de', 'de', 2), alt('/moved', 'pt', 3), alt('/gone', 'nl', 4),
            alt('/noindex', 'sv', 5), alt('/es', 'es', 6), link('https://e.com/never-crawled', { type: 'hreflang', anchor: 'da', position: 7 }),
        ]);
        store.links.replaceFrom(sid, u('/fr'), [alt('/fr', 'fr', 0), alt('/en', 'en', 1)]);
        store.links.replaceFrom(sid, u('/de'), [alt('/de', 'de', 0)]);
        store.links.replaceFrom(sid, u('/noindex'), [alt('/en', 'en', 0)]);
        store.links.replaceFrom(sid, u('/es'), [alt('/en', 'en', 0), link(u('/canon'), { type: 'canonical' })]);
        await run();
        const en = issuesOf('/en');
        expect(en['hreflang-target-not-ok']).toBe('2 alternates');
        expect(en['hreflang-missing-return']).toBe('1 alternate');
        expect(en['hreflang-target-noindex']).toBe('1 alternate');
        expect(en['hreflang-target-canonicalised']).toBe('1 alternate');
        expect(issuesOf('/fr')).not.toHaveProperty('hreflang-missing-return');
        expect(issuesOf('/de')['hreflang-missing-return']).toBeUndefined();
    });

    it('reads a batch of source pages by seq, and alternates, return links and canonicals by partial indexes', () => {
        const plan = (store.db.prepare(`EXPLAIN QUERY PLAN ${HREFLANG_SQL}`).all(sid, 0, 1000) as { detail: string }[]).map((r) => r.detail);
        expect(plan.join('\n')).toMatch(/SEARCH s USING INDEX pages_session_seq/);
        expect(plan.join('\n')).toMatch(/SEARCH h USING COVERING INDEX links_hreflang/);
        expect(plan.join('\n')).toMatch(/SEARCH r USING COVERING INDEX links_hreflang/);
        expect(plan.join('\n')).toMatch(/SEARCH c USING (COVERING )?INDEX links_canonical/);
        // Never every edge of the session (or of a target) by session id alone.
        expect(plan.some((d) => /links_session_(from|to) \(session_id=\?\)$/.test(d))).toBe(false);
    });

    it('leaves hreflang analysis out of list sessions', () => {
        for (const id of ['hreflang-target-not-ok', 'hreflang-missing-return', 'hreflang-target-noindex', 'hreflang-target-canonicalised']) {
            expect(LIST_MODE_SKIPPED_ISSUES.has(id)).toBe(true);
        }
    });

    it('flags orphan and single-inlink pages', async () => {
        page('/', { crawlDepth: 0 });
        page('/o');
        page('/s');
        page('/m');
        store.links.replaceFrom(sid, u('/'), [
            link(u('/s'), { position: 0 }),
            link(u('/s'), { position: 1 }),
            link(u('/m'), { position: 2 }),
            link(u('/o'), { type: 'canonical', position: 3 }),
        ]);
        store.links.replaceFrom(sid, u('/s'), [link(u('/m'))]);
        await run();
        expect(issuesOf('/')).not.toHaveProperty('arch-orphan');
        expect(issuesOf('/o')).toHaveProperty('arch-orphan', null);
        expect(issuesOf('/s')).toHaveProperty('arch-single-inlink', null);
        expect(issuesOf('/s')).not.toHaveProperty('arch-orphan');
        expect(issuesOf('/m')).not.toHaveProperty('arch-single-inlink');
        expect(issuesOf('/m')).not.toHaveProperty('arch-orphan');
    });

    it('skips link-graph issues on a list session, keeping the others', async () => {
        page('/', { crawlDepth: 0 });
        page('/o');
        page('/s');
        page('/gone', { statusCode: 404, fetchStatus: 'http-error' });
        store.links.replaceFrom(sid, u('/'), [link(u('/s')), link(u('/gone'), { position: 1 })]);
        store.sessions.update(sid, { mode: 'list' });
        await run();
        const all = Object.keys({ ...issuesOf('/'), ...issuesOf('/o'), ...issuesOf('/s') });
        for (const id of LIST_MODE_SKIPPED_ISSUES) expect(all).not.toContain(id);
        expect(issuesOf('/')).toHaveProperty('links-to-broken');
        expect([...LIST_MODE_SKIPPED_ISSUES].sort()).toEqual([
            'arch-orphan', 'arch-single-inlink', 'canonical-unlinked', 'hreflang-missing-return', 'hreflang-target-canonicalised',
            'hreflang-target-noindex', 'hreflang-target-not-ok', 'sitemap-orphan',
        ]);
    });

    it('re-runs page checks with current thresholds and keeps page rows', async () => {
        page('/a', { title: 'A perfectly reasonable page title here' });
        const urlId = store.urls.idOf(sid, u('/a'))!;
        store.db.prepare("DELETE FROM page_issues WHERE session_id = ? AND url_id = ?").run(sid, urlId);
        store.db
            .prepare("INSERT INTO page_issues (session_id, url_id, issue_id, source, detail) VALUES (?, ?, 'title-missing', 'page', NULL)")
            .run(sid, urlId);
        await run();
        const expected = runPageChecks(store.pages.getByUrl(sid, u('/a'))!);
        expect(expected.length).toBeGreaterThan(0);
        const pageRows = store.db
            .prepare("SELECT issue_id, detail FROM page_issues WHERE session_id = ? AND url_id = ? AND source = 'page' ORDER BY issue_id")
            .all(sid, urlId);
        expect(pageRows).toEqual(
            expected.map((h) => ({ issue_id: h.issueId, detail: h.detail })).sort((x, y) => x.issue_id.localeCompare(y.issue_id)),
        );
        expect(issuesOf('/a')).not.toHaveProperty('title-missing');
    });

    it('refuses to write page-scope or unknown ids as analysis hits', () => {
        expect(() => assertAnalysisScope([{ urlId: 1, issueId: 'title-duplicate', detail: '2 pages' }])).not.toThrow();
        expect(() => assertAnalysisScope([{ urlId: 1, issueId: 'title-missing', detail: null }])).toThrow(/title-missing/);
        expect(() => assertAnalysisScope([{ urlId: 1, issueId: 'no-such-issue', detail: null }])).toThrow(/no-such-issue/);
    });

    it('is idempotent', async () => {
        page('/a', { title: 'Same' });
        page('/b', { title: 'Same' });
        page('/404', { statusCode: 404, fetchStatus: 'http-error' });
        store.links.replaceFrom(sid, u('/a'), [link(u('/404'))]);
        hop('/r1', '/r2');
        hop('/r2', '/a');
        await run();
        const first = allRows();
        expect(first.length).toBeGreaterThan(0);
        await run();
        expect(allRows()).toEqual(first);
    });

    it('writes analysis hits in transactions of at most 5,000 rows, each lock-checked, yielding between them', async () => {
        const hitsOf = (issueId: string): AnalysisHit[] =>
            Array.from({ length: 12_000 }, (_, i) => ({ urlId: i + 1, issueId, detail: '2 pages' }));
        const analysisRows = () =>
            (store.db.prepare("SELECT COUNT(*) AS n FROM page_issues WHERE session_id = ? AND source = 'analysis'").get(sid) as { n: number }).n;
        await writeAnalysisHits(store, sid, hitsOf('title-duplicate'));
        // An analysis row of an id the registry no longer knows is replaced too.
        store.db
            .prepare("INSERT INTO page_issues (session_id, url_id, issue_id, source, detail) VALUES (?, 1, 'zz-retired', 'analysis', NULL)")
            .run(sid);

        // The analysis rows at each commit, and how often the session lock was checked.
        const atCommit: number[] = [];
        const exec = store.db.exec.bind(store.db);
        vi.spyOn(store.db, 'exec').mockImplementation((sql: string) => {
            if (sql === 'COMMIT') atCommit.push(analysisRows());
            return exec(sql);
        });
        const lockChecks = vi.spyOn(store.sessions, 'lockedBy');
        let seenMidWrite: number | undefined;
        setImmediate(() => {
            seenMidWrite = analysisRows();
        });

        await writeAnalysisHits(store, sid, hitsOf('h1-duplicate'));

        // Re-replacing 12,001 rows with 12,000: chunked deletes, then chunked inserts.
        expect(atCommit.length).toBeGreaterThanOrEqual(6);
        let before = 12_001;
        for (const n of atCommit) {
            expect(Math.abs(n - before)).toBeLessThanOrEqual(5000);
            before = n;
        }
        expect(lockChecks).toHaveBeenCalledTimes(atCommit.length);
        // The event loop ran between chunks.
        expect(seenMidWrite).toBeGreaterThan(0);
        expect(seenMidWrite).toBeLessThan(12_001);
        expect(
            store.db.prepare("SELECT issue_id, COUNT(*) AS n FROM page_issues WHERE session_id = ? AND source = 'analysis' GROUP BY issue_id").all(sid),
        ).toEqual([{ issue_id: 'h1-duplicate', n: 12_000 }]);
    });

    it('works on an upgraded old session with null audit columns', async () => {
        page('/a', { ...NO_AUDIT_FIELDS, title: 'Old' });
        page('/b', { ...NO_AUDIT_FIELDS, title: 'Old' });
        // As after the version 4 migration: every audit column of an old row is NULL.
        store.db.prepare('UPDATE pages SET h2 = NULL, h2_count = NULL, title_count = NULL, h1_count = NULL WHERE session_id = ?').run(sid);
        await expect(run()).resolves.toBeDefined();
        const h2Rows = store.db
            .prepare("SELECT COUNT(*) AS n FROM page_issues WHERE session_id = ? AND issue_id LIKE 'h2-%'")
            .get(sid) as { n: number };
        expect(h2Rows.n).toBe(0);
        expect(issuesOf('/a')['title-duplicate']).toBe('2 pages');
    });
});
