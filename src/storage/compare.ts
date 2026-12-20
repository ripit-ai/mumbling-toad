/**
 * Comparing two sessions of one database: URLs matched by their text. Computed on demand with SQL (nothing
 * stored), so a comparison follows a session that is still crawling or was re-analysed.
 */
import { ACCESSIBILITY_ISSUES, accessibilityIssueId } from '../analysis/issues/accessibility.js';
import { HREFLANG_ISSUES } from '../analysis/issues/hreflang.js';
import { SOCIAL_ISSUES } from '../analysis/issues/social.js';
import { STRUCTURED_ISSUES } from '../analysis/issues/structured.js';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import type { IssuePriority } from '../analysis/issues/types.js';
import { STATIC_RULES } from '../crawler/extractors/accessibility.js';
import type { SessionRecord } from './sessions.js';
import type { Store } from './store.js';

export type CompareKind = 'changes' | 'added' | 'removed' | 'changed' | 'new-issues' | 'fixed-issues';

export interface CompareSummary {
    added: number;
    removed: number;
    changed: number;
    newIssues: number;
    fixedIssues: number;
    /** New rows of issues of type `issue`, by priority: what `--fail-on-new` checks. */
    newIssuesByPriority: Record<IssuePriority, number>;
}

export interface CompareRow {
    kind: 'added' | 'removed' | 'changed' | 'new-issue' | 'fixed-issue';
    url: string;
    /** A changed row's fields (`status 200→404 · title`), an issue row's detail; '' otherwise. */
    details: string;
    issueId: string | null;
    issueTitle: string | null;
    priority: IssuePriority | null;
}

type Params = Record<string, SQLInputValue>;

/** The part counts a `changes` window is read from. */
export type ChangeCounts = Pick<CompareSummary, 'added' | 'removed' | 'changed'>;

/** A kind's row count, from a summary (no query). */
export function kindCount(s: CompareSummary, kind: CompareKind): number {
    switch (kind) {
        case 'changes': return s.added + s.removed + s.changed;
        case 'added': return s.added;
        case 'removed': return s.removed;
        case 'changed': return s.changed;
        case 'new-issues': return s.newIssues;
        case 'fixed-issues': return s.fixedIssues;
    }
}

/** The current session's pages, each with its baseline row (b.* NULL when the URL is new). */
const MATCHED = `
FROM pages c
JOIN urls cu ON cu.session_id = c.session_id AND cu.id = c.url_id
LEFT JOIN urls bu ON bu.session_id = $base AND bu.url = cu.url
LEFT JOIN pages b ON b.session_id = bu.session_id AND b.url_id = bu.id
LEFT JOIN urls cr ON cr.session_id = c.session_id AND cr.id = c.redirect_url_id
LEFT JOIN urls br ON br.session_id = b.session_id AND br.id = b.redirect_url_id
WHERE c.session_id = $cur`;

const WORDS_CHANGED = `(ABS(COALESCE(c.word_count, 0) - COALESCE(b.word_count, 0)) >= 20
    AND ABS(COALESCE(c.word_count, 0) - COALESCE(b.word_count, 0)) > 0.1 * COALESCE(b.word_count, 0))`;

const CHANGED = `b.url_id IS NOT NULL AND (
    c.status_code IS NOT b.status_code OR c.fetch_status IS NOT b.fetch_status OR c.is_indexable IS NOT b.is_indexable
    OR c.title IS NOT b.title OR c.meta_description IS NOT b.meta_description OR c.h1 IS NOT b.h1
    OR c.canonical IS NOT b.canonical OR cr.url IS NOT br.url OR ${WORDS_CHANGED})`;

const REMOVED = `
FROM pages b
JOIN urls bu ON bu.session_id = b.session_id AND bu.id = b.url_id
LEFT JOIN urls cu ON cu.session_id = $cur AND cu.url = bu.url
LEFT JOIN pages c ON c.session_id = cu.session_id AND c.url_id = cu.id
WHERE b.session_id = $base AND c.url_id IS NULL`;

/** Issue rows of session `$side` whose (URL, issue) the other session lacks. */
const issueDiff = (side: '$cur' | '$base', other: '$cur' | '$base') => `
FROM page_issues i
JOIN urls iu ON iu.session_id = i.session_id AND iu.id = i.url_id
WHERE i.session_id = ${side} AND NOT EXISTS (
    SELECT 1 FROM urls ou JOIN page_issues oi ON oi.session_id = ou.session_id AND oi.url_id = ou.id AND oi.issue_id = i.issue_id
    WHERE ou.session_id = ${other} AND ou.url = iu.url)`;
/**
 * Issues a baseline crawled before content signals existed (migration 8: `lorem_ipsum` NULL on every row) can't
 * have: they are not "new" against it.
 */
const CONTENT_SIGNAL_ISSUES = "('content-exact-duplicate', 'content-near-duplicate', 'content-lorem-ipsum')";
/** Likewise for social tags and uncrawlable links (migration 10: `social_json` / `uncrawlable_json` NULL on every row). */
const idList = (defs: readonly { id: string }[]) => `(SELECT id FROM (${defs.map((d) => `SELECT '${d.id}' AS id`).join(' UNION ALL ')}))`;
/** Likewise for hreflang and structured data (migration 11: `hreflang_json` / `structured_json` NULL on every row). */
const GUARDS: [string, string][] = [
    [idList(SOCIAL_ISSUES), 'social_json'],
    ["('links-uncrawlable')", 'uncrawlable_json'],
    [idList(HREFLANG_ISSUES), 'hreflang_json'],
    [idList(STRUCTURED_ISSUES), 'structured_json'],
    // Migration 12.
    ["('performance-slow-response')", 'ttfb_ms'],
    ["('performance-large-html')", 'html_bytes'],
    // Migration 13.
    [idList(ACCESSIBILITY_ISSUES), 'accessibility_json'],
];
/** Spelling is optional: a crawl that checked no page's says nothing about new or fixed mistakes. */
const spellingGuard = (other: '$cur' | '$base') => `
    AND NOT (i.issue_id = 'content-spelling' AND NOT EXISTS (SELECT 1 FROM pages sp WHERE sp.session_id = ${other} AND sp.spelling_json IS NOT NULL))`;
const STATIC_IDS = new Set(STATIC_RULES.map(accessibilityIssueId));
/**
 * An accessibility issue is neither new nor fixed on a page the two crawls checked differently (axe-core or the HTML
 * alone: they disagree even on the rules both have, as only axe sees what a stylesheet hides), nor when only axe-core
 * can find it and the `other` crawl never ran it.
 */
const axeGuard = (other: '$cur' | '$base') => `
    AND NOT (i.issue_id IN ${idList(ACCESSIBILITY_ISSUES)} AND EXISTS (
        SELECT 1 FROM pages ip
        JOIN urls au ON au.session_id = ${other} AND au.url = iu.url
        JOIN pages ap ON ap.session_id = au.session_id AND ap.url_id = au.id
        WHERE ip.session_id = i.session_id AND ip.url_id = i.url_id
            AND json_extract(ap.accessibility_json, '$.engine') != json_extract(ip.accessibility_json, '$.engine')))
    AND NOT (i.issue_id IN ${idList(ACCESSIBILITY_ISSUES.filter((d) => !STATIC_IDS.has(d.id)))} AND
        NOT EXISTS (SELECT 1 FROM pages ap WHERE ap.session_id = ${other} AND json_extract(ap.accessibility_json, '$.engine') = 'axe'))`;
const NEW_ISSUES = `${issueDiff('$cur', '$base')}
    AND NOT (i.issue_id IN ${CONTENT_SIGNAL_ISSUES}
        AND NOT EXISTS (SELECT 1 FROM pages bp WHERE bp.session_id = $base AND bp.lorem_ipsum IS NOT NULL))
${GUARDS.map(([ids, column]) => `
    AND NOT (i.issue_id IN ${ids}
        AND NOT EXISTS (SELECT 1 FROM pages bp WHERE bp.session_id = $base AND bp.${column} IS NOT NULL))`).join('')}${axeGuard('$base')}${spellingGuard('$base')}`;
const FIXED_ISSUES = `${issueDiff('$base', '$cur')}${axeGuard('$cur')}${spellingGuard('$cur')}`;

const FROM: Record<Exclude<CompareKind, 'changes'>, string> = {
    added: `${MATCHED} AND b.url_id IS NULL`,
    removed: REMOVED,
    changed: `${MATCHED} AND ${CHANGED}`,
    'new-issues': NEW_ISSUES,
    'fixed-issues': FIXED_ISSUES,
};

const show = (v: unknown) => (v === null || v === undefined ? '—' : String(v));
const yesNo = (v: unknown) => (v === 1 ? 'yes' : v === 0 ? 'no' : '—');

/** The changed fields of a matched row, in a fixed order. */
function changedDetails(r: Record<string, unknown>): string {
    const parts: string[] = [];
    if (r['c_status'] !== r['b_status']) parts.push(`status ${show(r['b_status'])}→${show(r['c_status'])}`);
    if (r['c_fetch'] !== r['b_fetch']) parts.push(`fetch ${show(r['b_fetch'])}→${show(r['c_fetch'])}`);
    if (r['c_indexable'] !== r['b_indexable']) parts.push(`indexable ${yesNo(r['b_indexable'])}→${yesNo(r['c_indexable'])}`);
    if (r['c_title'] !== r['b_title']) parts.push('title');
    if (r['c_description'] !== r['b_description']) parts.push('meta description');
    if (r['c_h1'] !== r['b_h1']) parts.push('H1');
    if (r['c_canonical'] !== r['b_canonical']) parts.push('canonical');
    if (r['c_redirect'] !== r['b_redirect']) parts.push('redirect');
    const cw = (r['c_words'] as number | null) ?? 0;
    const bw = (r['b_words'] as number | null) ?? 0;
    if (Math.abs(cw - bw) >= 20 && Math.abs(cw - bw) > 0.1 * bw) parts.push(`words ${bw}→${cw}`);
    return parts.join(' · ');
}

const issueRow = (kind: 'new-issue' | 'fixed-issue', r: { url: string; issue_id: string; detail: string | null }): CompareRow => {
    const def = ISSUE_BY_ID.get(r.issue_id);
    return { kind, url: r.url, details: r.detail ?? '', issueId: r.issue_id, issueTitle: def?.title ?? r.issue_id, priority: def?.priority ?? null };
};

export class CompareRepo {
    constructor(private readonly db: DatabaseSync) {}

    private params(cur: number, base: number, extra: Params = {}): Params {
        return { $cur: cur, $base: base, ...extra };
    }

    count(cur: number, base: number, kind: CompareKind): number {
        if (kind === 'changes') return this.count(cur, base, 'added') + this.count(cur, base, 'removed') + this.count(cur, base, 'changed');
        return (this.db.prepare(`SELECT COUNT(*) AS n ${FROM[kind]}`).get(this.params(cur, base)) as { n: number }).n;
    }

    summary(cur: number, base: number): CompareSummary {
        const newIssuesByPriority: Record<IssuePriority, number> = { high: 0, medium: 0, low: 0 };
        const byIssue = this.db.prepare(`SELECT i.issue_id, COUNT(*) AS n ${NEW_ISSUES} GROUP BY i.issue_id`).all(this.params(cur, base)) as {
            issue_id: string;
            n: number;
        }[];
        for (const { issue_id, n } of byIssue) {
            const def = ISSUE_BY_ID.get(issue_id);
            if (def?.type === 'issue') newIssuesByPriority[def.priority] += n;
        }
        return {
            added: this.count(cur, base, 'added'),
            removed: this.count(cur, base, 'removed'),
            changed: this.count(cur, base, 'changed'),
            newIssues: byIssue.reduce((sum, r) => sum + r.n, 0),
            fixedIssues: this.count(cur, base, 'fixed-issues'),
            newIssuesByPriority,
        };
    }

    /**
     * Rows `offset .. offset + limit - 1` of one kind. `changes` is the added, then removed, then changed rows,
     * windowed by `counts` when given (a summary's), else by counting each part.
     */
    rows(cur: number, base: number, kind: CompareKind, offset: number, limit: number, counts?: ChangeCounts): CompareRow[] {
        if (kind === 'changes') {
            const out: CompareRow[] = [];
            let skip = offset;
            for (const part of ['added', 'removed', 'changed'] as const) {
                if (out.length >= limit) break;
                const n = counts ? counts[part] : this.count(cur, base, part);
                if (skip >= n) {
                    skip -= n;
                    continue;
                }
                out.push(...this.rows(cur, base, part, skip, limit - out.length));
                skip = 0;
            }
            return out;
        }
        const { sql, map } = this.query(kind);
        const rows = this.db.prepare(`${sql} LIMIT $limit OFFSET $offset`).all(this.params(cur, base, { $limit: limit, $offset: offset }));
        return (rows as Record<string, unknown>[]).map(map);
    }

    /** Every row of one kind, streamed by one statement per part (exports: no OFFSET paging, no re-counting). */
    *iterate(cur: number, base: number, kind: CompareKind): Generator<CompareRow> {
        if (kind === 'changes') {
            for (const part of ['added', 'removed', 'changed'] as const) yield* this.iterate(cur, base, part);
            return;
        }
        const { sql, map } = this.query(kind);
        for (const r of this.db.prepare(sql).iterate(this.params(cur, base))) yield map(r as Record<string, unknown>);
    }

    /** One kind's ordered SELECT (without LIMIT) and its row mapping. */
    private query(kind: Exclude<CompareKind, 'changes'>): { sql: string; map: (r: Record<string, unknown>) => CompareRow } {
        switch (kind) {
            case 'added':
            case 'changed':
                return {
                    sql: `SELECT cu.url, c.status_code AS c_status, b.status_code AS b_status, c.fetch_status AS c_fetch, b.fetch_status AS b_fetch,
                        c.is_indexable AS c_indexable, b.is_indexable AS b_indexable, c.title AS c_title, b.title AS b_title,
                        c.meta_description AS c_description, b.meta_description AS b_description, c.h1 AS c_h1, b.h1 AS b_h1,
                        c.canonical AS c_canonical, b.canonical AS b_canonical, cr.url AS c_redirect, br.url AS b_redirect,
                        c.word_count AS c_words, b.word_count AS b_words
                     ${FROM[kind]} ORDER BY c.seq`,
                    map: (r) => ({
                        kind, url: r['url'] as string, details: kind === 'changed' ? changedDetails(r) : '', issueId: null, issueTitle: null, priority: null,
                    }),
                };
            case 'removed':
                return {
                    sql: `SELECT bu.url ${REMOVED} ORDER BY b.seq`,
                    map: (r) => ({ kind: 'removed', url: r['url'] as string, details: '', issueId: null, issueTitle: null, priority: null }),
                };
            case 'new-issues':
            case 'fixed-issues':
                return {
                    sql: `SELECT iu.url, i.issue_id, i.detail ${FROM[kind]} ORDER BY iu.url, i.issue_id`,
                    map: (r) => issueRow(kind === 'new-issues' ? 'new-issue' : 'fixed-issue', r as { url: string; issue_id: string; detail: string | null }),
                };
        }
    }
}

/** A finished crawl whose analysis completed: its issue rows are the whole set, so a comparison is fair. */
export const isCompleteBaseline = (s: SessionRecord): boolean => s.status === 'finished' && s.analysisStatus === 'done';

/**
 * The session `--compare-with previous` and the `C` menu suggest: among the sessions with a lower id that are
 * not running, of the same mode, with the same start URL (spider) or list source (list), the latest complete
 * one (isCompleteBaseline), else the latest. Null when there is none.
 */
export function previousSession(store: Store, id: number): SessionRecord | null {
    const current = store.sessions.get(id);
    if (!current) return null;
    let latest: SessionRecord | null = null;
    let complete: SessionRecord | null = null;
    for (const s of store.sessions.list()) {
        if (s.id >= id || s.status === 'running' || s.mode !== current.mode) continue;
        if (current.mode === 'list' ? s.listSource !== current.listSource : s.startUrl !== current.startUrl) continue;
        if (!latest || s.id > latest.id) latest = s;
        if (isCompleteBaseline(s) && (!complete || s.id > complete.id)) complete = s;
    }
    return complete ?? latest;
}
