import { validHreflangCode } from '../../crawler/extractors/hreflang.js';
import type { HreflangEntry } from '../../crawler/types.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

/** Codes listed in a detail, at most. */
const DETAIL_CODES = 5;

/** The page's hreflang entries when it is an HTML 2xx page that declares any, else null. */
function entries(p: CheckPage): HreflangEntry[] | null {
    return isHtmlOk(p) && p.hreflang && p.hreflang.length > 0 ? p.hreflang : null;
}

function withoutFragment(url: string): string {
    const hash = url.indexOf('#');
    return hash < 0 ? url : url.slice(0, hash);
}

/** `codes` without repeats (first spelling kept), at most DETAIL_CODES, joined for a detail. */
function codeList(codes: readonly string[]): string {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of codes) {
        if (seen.has(c.toLowerCase())) continue;
        seen.add(c.toLowerCase());
        out.push(c);
    }
    return out.slice(0, DETAIL_CODES).join(', ');
}

const base = { category: 'hreflang', scope: 'page' } as const;

export const HREFLANG_ISSUES: IssueDef[] = [
    {
        ...base,
        id: 'hreflang-invalid-code',
        type: 'issue',
        priority: 'high',
        title: 'Invalid hreflang code',
        description: 'An hreflang code is not x-default or an ISO 639-1 language with an optional ISO 3166-1 region (en, en-GB), so search engines ignore that alternate.',
        howToFix: 'Use codes like en, en-GB, pt-BR or x-default (a hyphen, not an underscore; GB, not UK).',
        check: (p) => {
            const bad = (entries(p) ?? []).filter((e) => !validHreflangCode(e.code)).map((e) => e.code || '(empty)');
            return bad.length > 0 && codeList(bad);
        },
    },
    {
        ...base,
        id: 'hreflang-missing-self',
        type: 'warning',
        priority: 'medium',
        title: 'Hreflang missing self-reference',
        description: 'The page lists hreflang alternates but not itself, so search engines may not treat the set as complete.',
        howToFix: "Add an hreflang entry for the page's own URL and language.",
        check: (p) => {
            const list = entries(p);
            if (!list) return false;
            const self = withoutFragment(p.url);
            return !list.some((e) => withoutFragment(e.url) === self) && null;
        },
    },
    {
        ...base,
        id: 'hreflang-missing-x-default',
        type: 'opportunity',
        priority: 'low',
        title: 'Hreflang missing x-default',
        description: 'The alternates have no x-default, the version for users whose language matches none of them.',
        howToFix: 'Add hreflang="x-default" pointing to the default or language-picker page.',
        check: (p) => {
            const list = entries(p);
            return list !== null && !list.some((e) => e.code.toLowerCase() === 'x-default') && null;
        },
    },
    {
        ...base,
        id: 'hreflang-multiple-urls',
        type: 'warning',
        priority: 'medium',
        title: 'Hreflang code with several URLs',
        description: 'One hreflang code points to different URLs, so search engines can\'t tell which is the alternate.',
        howToFix: 'Give each language (and region) exactly one URL.',
        check: (p) => {
            const urls = new Map<string, Set<string>>();
            const spelling = new Map<string, string>();
            for (const e of entries(p) ?? []) {
                const key = e.code.toLowerCase();
                if (!urls.has(key)) {
                    urls.set(key, new Set());
                    spelling.set(key, e.code);
                }
                urls.get(key)!.add(withoutFragment(e.url));
            }
            const multi = [...urls].filter(([, set]) => set.size > 1).map(([key]) => spelling.get(key)!);
            return multi.length > 0 && codeList(multi);
        },
    },
    {
        category: 'hreflang',
        scope: 'analysis',
        id: 'hreflang-target-not-ok',
        type: 'issue',
        priority: 'high',
        title: 'Hreflang alternate not OK',
        description: 'An hreflang alternate redirects, returns an error or gave no response, so search engines drop it from the set.',
        howToFix: 'Point hreflang at the final, 200 URL of each alternate.',
    },
    {
        category: 'hreflang',
        scope: 'analysis',
        id: 'hreflang-missing-return',
        type: 'issue',
        priority: 'high',
        title: 'Hreflang missing return link',
        description: "An alternate doesn't list this page back. Search engines ignore hreflang pairs that aren't confirmed both ways.",
        howToFix: 'Make every page in the set list every other page, itself included.',
    },
    {
        category: 'hreflang',
        scope: 'analysis',
        id: 'hreflang-target-noindex',
        type: 'warning',
        priority: 'medium',
        title: 'Hreflang alternate not indexable',
        description: 'An hreflang alternate is noindex (or otherwise not indexable), so it can\'t be shown for its language.',
        howToFix: 'List only indexable pages as alternates, or make the alternate indexable.',
    },
    {
        category: 'hreflang',
        scope: 'analysis',
        id: 'hreflang-target-canonicalised',
        type: 'warning',
        priority: 'medium',
        title: 'Hreflang alternate canonicalised',
        description: 'An hreflang alternate declares a canonical to another URL, which conflicts with listing it as an alternate.',
        howToFix: 'List the canonical URL of each alternate.',
    },
];
