import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { FetchStatus, MixedContent, NewPage, PageData, RedirectType, SecurityHeaders, HreflangEntry, SocialTags, StoredDirectives, StructuredData, UncrawlableLinks, AccessibilityResult, SpellingResult } from '../crawler/types.js';
import { runPageChecks } from '../analysis/issues/registry.js';
import { IssueRepo } from './issues.js';
import { buildOrderBy, buildWhere, hasFilters, isDefaultQuery, isLargeFolder, type PageQuery } from './page-query.js';
import type { UrlRepo } from './urls.js';

type Row = Record<string, SQLInputValue>;

/** The joins every page read uses: `u` is the page's url, `f` its final url, `r` its redirect target. */
const FROM = `FROM pages p
JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
LEFT JOIN urls f ON f.session_id = p.session_id AND f.id = p.final_url_id
LEFT JOIN urls r ON r.session_id = p.session_id AND r.id = p.redirect_url_id`;

const SELECT = `
SELECT p.seq, u.url AS url, f.url AS final_url, r.url AS redirect_url,
       p.status_code, p.fetch_status, p.error_message, p.content_type, p.response_time_ms, p.crawl_depth,
       p.title, p.meta_description, p.h1, p.word_count, p.canonical, p.meta_robots, p.x_robots_tag,
       p.is_indexable, p.indexability_reasons_json, p.redirect_type,
       p.inlinks_count, p.unique_inlinks_count, p.outlinks_count, p.crawled_at, p.screenshot_path,
       p.title_count, p.meta_description_count, p.h1_count, p.h1_2, p.h2_count, p.h2, p.first_heading_level,
       p.title_outside_head, p.meta_description_outside_head, p.canonical_outside_head,
       p.canonicals_json, p.canonical_header, p.directives_json, p.security_json, p.mixed_content_json,
       p.insecure_form_count, p.unsafe_blank_count, p.protocol_relative_count, p.link_score,
       p.content_hash, p.content_minhash, p.lorem_ipsum, p.custom_json, p.social_json, p.uncrawlable_json, p.hreflang_json, p.structured_json,
       p.ttfb_ms, p.html_bytes, p.accessibility_json, p.spelling_json,
       (SELECT COUNT(*) FROM sitemap_urls su WHERE su.session_id = p.session_id AND su.url_id = p.url_id) AS in_sitemap
${FROM}`;

const WINDOW_SQL = `${SELECT} WHERE p.session_id = ? AND p.seq > ? ORDER BY p.seq LIMIT ?`;

function nullableBool(v: SQLInputValue | undefined): boolean | null {
    return v === null || v === undefined ? null : v === 1;
}

function parseJson<T>(v: SQLInputValue | undefined): T | null {
    return typeof v === 'string' ? (JSON.parse(v) as T) : null;
}

function jsonOrNull(v: unknown): string | null {
    return v === null || v === undefined ? null : JSON.stringify(v);
}

function boolOrNull(v: boolean | null): 0 | 1 | null {
    return v === null ? null : v ? 1 : 0;
}

function toPage(r: Row): PageData {
    return {
        seq: r['seq'] as number,
        url: r['url'] as string,
        finalUrl: (r['final_url'] as string | null) ?? (r['url'] as string),
        statusCode: r['status_code'] as number | null,
        fetchStatus: r['fetch_status'] as FetchStatus,
        errorMessage: r['error_message'] as string | null,
        contentType: (r['content_type'] as string | null) ?? '',
        responseTimeMs: (r['response_time_ms'] as number | null) ?? 0,
        ttfbMs: (r['ttfb_ms'] as number | null) ?? null,
        htmlBytes: (r['html_bytes'] as number | null) ?? null,
        crawlDepth: (r['crawl_depth'] as number | null) ?? 0,
        title: (r['title'] as string | null) ?? '',
        metaDescription: (r['meta_description'] as string | null) ?? '',
        h1: (r['h1'] as string | null) ?? '',
        wordCount: (r['word_count'] as number | null) ?? 0,
        canonical: (r['canonical'] as string | null) ?? '',
        metaRobots: (r['meta_robots'] as string | null) ?? '',
        xRobotsTag: (r['x_robots_tag'] as string | null) ?? '',
        isIndexable: r['is_indexable'] === 1,
        indexabilityReasons: r['indexability_reasons_json']
            ? (JSON.parse(r['indexability_reasons_json'] as string) as string[])
            : [],
        redirectUrl: r['redirect_url'] as string | null,
        redirectType: r['redirect_type'] as RedirectType | null,
        inlinksCount: r['inlinks_count'] as number | null,
        uniqueInlinksCount: r['unique_inlinks_count'] as number | null,
        outlinksCount: r['outlinks_count'] as number | null,
        crawledAt: (r['crawled_at'] as number | null) ?? 0,
        screenshotPath: (r['screenshot_path'] as string | null) ?? null,
        titleCount: (r['title_count'] as number | null) ?? null,
        metaDescriptionCount: (r['meta_description_count'] as number | null) ?? null,
        h1Count: (r['h1_count'] as number | null) ?? null,
        h1Second: (r['h1_2'] as string | null) ?? null,
        h2Count: (r['h2_count'] as number | null) ?? null,
        h2: (r['h2'] as string | null) ?? null,
        firstHeadingLevel: (r['first_heading_level'] as number | null) ?? null,
        titleOutsideHead: nullableBool(r['title_outside_head']),
        metaDescriptionOutsideHead: nullableBool(r['meta_description_outside_head']),
        canonicalOutsideHead: nullableBool(r['canonical_outside_head']),
        canonicals: parseJson<string[]>(r['canonicals_json']),
        canonicalHeader: (r['canonical_header'] as string | null) ?? null,
        directives: parseJson<StoredDirectives>(r['directives_json']),
        security: parseJson<SecurityHeaders>(r['security_json']),
        mixedContent: parseJson<MixedContent>(r['mixed_content_json']),
        insecureFormCount: (r['insecure_form_count'] as number | null) ?? null,
        unsafeBlankCount: (r['unsafe_blank_count'] as number | null) ?? null,
        protocolRelativeCount: (r['protocol_relative_count'] as number | null) ?? null,
        contentHash: (r['content_hash'] as string | null) ?? null,
        contentMinhash: (r['content_minhash'] as Uint8Array | null) ?? null,
        loremIpsum: nullableBool(r['lorem_ipsum']),
        custom: parseJson<Record<string, string | number>>(r['custom_json']),
        social: parseJson<SocialTags>(r['social_json']),
        uncrawlableLinks: parseJson<UncrawlableLinks>(r['uncrawlable_json']),
        hreflang: parseJson<HreflangEntry[]>(r['hreflang_json']),
        structured: parseJson<StructuredData>(r['structured_json']),
        accessibility: parseJson<AccessibilityResult>(r['accessibility_json']),
        spelling: parseJson<SpellingResult>(r['spelling_json']),
        linkScore: (r['link_score'] as number | null) ?? null,
        inSitemap: (r['in_sitemap'] as number | undefined) ?? 0,
    };
}

const UPSERT_SQL = `INSERT INTO pages (session_id, url_id, seq, final_url_id, status_code, fetch_status, error_message,
        content_type, response_time_ms, crawl_depth, title, meta_description, h1, word_count, canonical,
        meta_robots, x_robots_tag, is_indexable, indexability_reasons_json, redirect_url_id, redirect_type,
        outlinks_count, crawled_at, screenshot_path,
        title_count, meta_description_count, h1_count, h1_2, h2_count, h2, first_heading_level,
        title_outside_head, meta_description_outside_head, canonical_outside_head,
        canonicals_json, canonical_header, directives_json, security_json, mixed_content_json,
        insecure_form_count, unsafe_blank_count, protocol_relative_count, content_hash, content_minhash, lorem_ipsum, custom_json,
        social_json, uncrawlable_json, hreflang_json, structured_json, ttfb_ms, html_bytes, accessibility_json, spelling_json)
     VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM pages WHERE session_id = ?),
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id, url_id) DO UPDATE SET
        final_url_id = excluded.final_url_id, status_code = excluded.status_code,
        fetch_status = excluded.fetch_status, error_message = excluded.error_message,
        content_type = excluded.content_type, response_time_ms = excluded.response_time_ms,
        crawl_depth = excluded.crawl_depth, title = excluded.title,
        meta_description = excluded.meta_description, h1 = excluded.h1, word_count = excluded.word_count,
        canonical = excluded.canonical, meta_robots = excluded.meta_robots,
        x_robots_tag = excluded.x_robots_tag, is_indexable = excluded.is_indexable,
        indexability_reasons_json = excluded.indexability_reasons_json,
        redirect_url_id = excluded.redirect_url_id, redirect_type = excluded.redirect_type,
        outlinks_count = excluded.outlinks_count, crawled_at = excluded.crawled_at,
        screenshot_path = excluded.screenshot_path,
        title_count = excluded.title_count, meta_description_count = excluded.meta_description_count,
        h1_count = excluded.h1_count, h1_2 = excluded.h1_2, h2_count = excluded.h2_count, h2 = excluded.h2,
        first_heading_level = excluded.first_heading_level, title_outside_head = excluded.title_outside_head,
        meta_description_outside_head = excluded.meta_description_outside_head,
        canonical_outside_head = excluded.canonical_outside_head, canonicals_json = excluded.canonicals_json,
        canonical_header = excluded.canonical_header, directives_json = excluded.directives_json,
        security_json = excluded.security_json, mixed_content_json = excluded.mixed_content_json,
        insecure_form_count = excluded.insecure_form_count, unsafe_blank_count = excluded.unsafe_blank_count,
        protocol_relative_count = excluded.protocol_relative_count, content_hash = excluded.content_hash,
        content_minhash = excluded.content_minhash, lorem_ipsum = excluded.lorem_ipsum, custom_json = excluded.custom_json,
        social_json = excluded.social_json, uncrawlable_json = excluded.uncrawlable_json,
        hreflang_json = excluded.hreflang_json, structured_json = excluded.structured_json,
        ttfb_ms = excluded.ttfb_ms, html_bytes = excluded.html_bytes, accessibility_json = excluded.accessibility_json,
        spelling_json = excluded.spelling_json`;

export class PageRepo {
    /** upsertPage's statements, prepared on first use (they run in every buffered page op). */
    private stmts?: { seqOf: StatementSync; upsert: StatementSync };

    constructor(
        private readonly db: DatabaseSync,
        private readonly urls: UrlRepo,
        private readonly issues: IssueRepo = new IssueRepo(db, urls),
    ) {}

    private get statements(): { seqOf: StatementSync; upsert: StatementSync } {
        return (this.stmts ??= {
            seqOf: this.db.prepare('SELECT seq FROM pages WHERE session_id = ? AND url_id = ?'),
            upsert: this.db.prepare(UPSERT_SQL),
        });
    }

    /**
     * Insert or replace a page, idempotent by (session_id, url_id). A re-crawl keeps its original seq.
     * Returns the seq.
     */
    upsert(sessionId: number, page: NewPage): number {
        return this.upsertPage(sessionId, page).seq;
    }

    /**
     * Like `upsert`, also reporting whether a new row was inserted (rather than a re-crawl updated), so
     * callers can keep a page count without re-counting. Also replaces the page's page-scope issues.
     *
     * seq invariant: a session's seqs are contiguous 1..N. A new row takes MAX(seq) + 1, an update keeps
     * its seq, a rolled-back insert takes its seq with it, and rows are only ever deleted all at once
     * (clearSession, or the session's cascade delete). `window` relies on this.
     */
    upsertPage(sessionId: number, page: NewPage): { seq: number; inserted: boolean } {
        const urlId = this.urls.intern(sessionId, page.url);
        const finalId = this.urls.intern(sessionId, page.finalUrl);
        const redirectId = page.redirectUrl ? this.urls.intern(sessionId, page.redirectUrl) : null;
        const { seqOf, upsert } = this.statements;
        const existing = seqOf.get(sessionId, urlId) as { seq: number } | undefined;
        upsert.run(
            sessionId,
            urlId,
            sessionId,
            finalId,
            page.statusCode,
            page.fetchStatus,
            page.errorMessage,
            page.contentType,
            page.responseTimeMs,
            page.crawlDepth,
            page.title,
            page.metaDescription,
            page.h1,
            page.wordCount,
            page.canonical,
            page.metaRobots,
            page.xRobotsTag,
            page.isIndexable ? 1 : 0,
            JSON.stringify(page.indexabilityReasons),
            redirectId,
            page.redirectType,
            page.outlinksCount,
            page.crawledAt,
            page.screenshotPath,
            page.titleCount,
            page.metaDescriptionCount,
            page.h1Count,
            page.h1Second,
            page.h2Count,
            page.h2,
            page.firstHeadingLevel,
            boolOrNull(page.titleOutsideHead),
            boolOrNull(page.metaDescriptionOutsideHead),
            boolOrNull(page.canonicalOutsideHead),
            jsonOrNull(page.canonicals),
            page.canonicalHeader,
            jsonOrNull(page.directives),
            jsonOrNull(page.security),
            jsonOrNull(page.mixedContent),
            page.insecureFormCount,
            page.unsafeBlankCount,
            page.protocolRelativeCount,
            page.contentHash,
            page.contentMinhash,
            boolOrNull(page.loremIpsum),
            jsonOrNull(page.custom),
            jsonOrNull(page.social),
            jsonOrNull(page.uncrawlableLinks),
            jsonOrNull(page.hreflang),
            jsonOrNull(page.structured),
            page.ttfbMs,
            page.htmlBytes,
            jsonOrNull(page.accessibility),
            jsonOrNull(page.spelling),
        );
        this.issues.replaceForPage(sessionId, urlId, runPageChecks(page));
        if (existing) return { seq: existing.seq, inserted: false };
        return { seq: (seqOf.get(sessionId, urlId) as { seq: number }).seq, inserted: true };
    }

    /**
     * Insert the row only if the session has no row for its URL yet; never overwrites. Returns whether a
     * row was inserted. Used for robots-blocked rows, which must not replace a page that was fetched.
     */
    insertPageIfAbsent(sessionId: number, page: NewPage): boolean {
        const urlId = this.urls.intern(sessionId, page.url);
        const exists = this.statements.seqOf.get(sessionId, urlId);
        if (exists) return false;
        return this.upsertPage(sessionId, page).inserted;
    }

    /**
     * Pages matching `query`'s filters; its sort cannot change the count, but an unknown sort key throws,
     * as in `window`.
     */
    count(sessionId: number, query: PageQuery = {}): number {
        buildOrderBy(query);
        if (!hasFilters(query)) {
            return (this.db.prepare('SELECT COUNT(*) AS n FROM pages WHERE session_id = ?').get(sessionId) as { n: number }).n;
        }
        const where = this.where(sessionId, query);
        return (this.db.prepare(`SELECT COUNT(*) AS n ${FROM} WHERE ${where.sql}`).get(...where.params) as { n: number }).n;
    }

    private where(sessionId: number, query: PageQuery) {
        return buildWhere(sessionId, query, query.folder !== undefined && isLargeFolder(this.db, sessionId, query.folder));
    }

    countFetched(sessionId: number): number {
        return (
            this.db
                .prepare("SELECT COUNT(*) AS n FROM pages WHERE session_id = ? AND fetch_status != 'blocked-robots'")
                .get(sessionId) as { n: number }
        ).n;
    }

    /**
     * One window of the pages matching `query`, by row index: rows `offset + 1 .. offset + limit`. For the
     * default query (crawl order, no filter) seqs are contiguous 1..N (see upsertPage), so it seeks on the
     * (session_id, seq) index instead of skipping `offset` rows. Any other query filters with `buildWhere`,
     * sorts by its whitelisted sort column with seq as the tiebreak, and pages with LIMIT/OFFSET.
     * Throws on a sort key outside SORT_SQL.
     */
    window(sessionId: number, offset: number, limit: number, query: PageQuery = {}): PageData[] {
        if (isDefaultQuery(query)) {
            return this.db
                .prepare(WINDOW_SQL)
                .all(sessionId, offset, limit)
                .map((r) => toPage(r as Row));
        }
        const orderBy = buildOrderBy(query);
        const where = this.where(sessionId, query);
        return this.db
            .prepare(`${SELECT} WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
            .all(...where.params, limit, offset)
            .map((r) => toPage(r as Row));
    }

    /** EXPLAIN QUERY PLAN text of the window query, for tests. */
    explainWindow(): string {
        const rows = this.db.prepare(`EXPLAIN QUERY PLAN ${WINDOW_SQL}`).all(0, 0, 0) as Row[];
        return rows.map((r) => String(r['detail'])).join('\n');
    }

    getByUrl(sessionId: number, url: string): PageData | undefined {
        const r = this.db.prepare(`${SELECT} WHERE p.session_id = ? AND u.url = ?`).get(sessionId, url);
        return r ? toPage(r as Row) : undefined;
    }

    /**
     * Stream the pages matching `query` in its order. The default query uses keyset pagination on seq. Any
     * other query reads its ordered seq list in one statement first (a snapshot: rows written later are not
     * yielded, and each row is yielded once), then loads the rows in seq batches, keeping that order.
     */
    *iterate(sessionId: number, batchSize = 5000, query: PageQuery = {}): Generator<PageData> {
        if (!isDefaultQuery(query)) {
            const orderBy = buildOrderBy(query);
            const where = this.where(sessionId, query);
            const seqs = (
                this.db.prepare(`SELECT p.seq ${FROM} WHERE ${where.sql} ORDER BY ${orderBy}`).all(...where.params) as {
                    seq: number;
                }[]
            ).map((r) => r.seq);
            const batch = this.db.prepare(`${SELECT} WHERE p.session_id = ? AND p.seq IN (SELECT value FROM json_each(?))`);
            for (let i = 0; i < seqs.length; i += batchSize) {
                const ids = seqs.slice(i, i + batchSize);
                const bySeq = new Map<number, PageData>();
                for (const r of batch.all(sessionId, JSON.stringify(ids))) {
                    const p = toPage(r as Row);
                    bySeq.set(p.seq, p);
                }
                for (const seq of ids) {
                    const p = bySeq.get(seq);
                    if (p) yield p;
                }
            }
            return;
        }
        let after = 0;
        for (;;) {
            const rows = this.db
                .prepare(`${SELECT} WHERE p.session_id = ? AND p.seq > ? ORDER BY p.seq LIMIT ?`)
                .all(sessionId, after, batchSize)
                .map((r) => toPage(r as Row));
            for (const p of rows) yield p;
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!.seq;
        }
    }

    /** Delete all crawl data for a session (the session row itself is kept), in its own transaction. */
    clearSession(sessionId: number): void {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            this.clearSessionInTransaction(sessionId);
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            throw e;
        } finally {
            this.urls.clearCache();
        }
    }

    /**
     * clearSession's deletes, inside a transaction the caller has open (it never BEGINs). The caller must
     * clear the url-id cache (`UrlRepo.clearCache`) after it commits or rolls back.
     */
    clearSessionInTransaction(sessionId: number): void {
        if (!this.db.isTransaction) throw new Error('clearSessionInTransaction needs an open transaction');
        const tables = [
            'pages', 'links', 'queue', 'redirect_chains', 'page_issues', 'images', 'page_images', 'sitemaps', 'sitemap_urls', 'urls',
        ];
        for (const t of tables) this.db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sessionId);
        // Sitemaps are read again on the next crawl.
        this.db.prepare('UPDATE sessions SET sitemaps_read_at = NULL WHERE id = ?').run(sessionId);
    }

    /** What the accessibility checks found on each page that loaded, in crawl order, read in batches. */
    iterateAccessibility(sessionId: number, batchSize: number): Generator<{ url: string; result: AccessibilityResult }> {
        return this.iterateResults<AccessibilityResult>('accessibility_json', sessionId, batchSize);
    }

    /** What the spelling check found on each page that loaded, in crawl order, read in batches. */
    iterateSpelling(sessionId: number, batchSize: number): Generator<{ url: string; result: SpellingResult }> {
        return this.iterateResults<SpellingResult>('spelling_json', sessionId, batchSize);
    }

    private *iterateResults<T>(column: 'accessibility_json' | 'spelling_json', sessionId: number, batchSize: number): Generator<{ url: string; result: T }> {
        const stmt = this.db.prepare(
            `SELECT p.seq, u.url, p.${column} AS json FROM pages p JOIN urls u ON u.session_id = p.session_id AND u.id = p.url_id
             WHERE p.session_id = ? AND p.seq > ? AND p.${column} IS NOT NULL AND p.fetch_status = 'ok' ORDER BY p.seq LIMIT ?`,
        );
        let after = 0;
        for (;;) {
            const rows = stmt.all(sessionId, after, batchSize) as { seq: number; url: string; json: string }[];
            for (const r of rows) yield { url: r.url, result: JSON.parse(r.json) as T };
            if (rows.length < batchSize) return;
            after = rows[rows.length - 1]!.seq;
        }
    }
}
