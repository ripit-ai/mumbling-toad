import { THRESHOLDS as T } from './thresholds.js';
import type { CheckPage, IssueDef } from './types.js';

/** The page URL parsed, or null when it doesn't parse (no hit). */
function parse(p: CheckPage): URL | null {
    try {
        return new URL(p.url);
    } catch {
        return null;
    }
}

/** A URL check: hits when `test` returns a detail string or null, never on an unparseable URL. */
const urlCheck =
    (test: (u: URL, p: CheckPage) => string | null | false) =>
    (p: CheckPage): string | null | false => {
        const u = parse(p);
        return u !== null && test(u, p);
    };

const pathAndSearch = (u: URL): string => u.pathname + u.search;

function firstRepeatedSegment(pathname: string): string | null {
    const seen = new Set<string>();
    for (const segment of pathname.split('/')) {
        if (segment === '') continue;
        const s = segment.toLowerCase();
        if (seen.has(s)) return s;
        seen.add(s);
    }
    return null;
}

export const URL_ISSUES: IssueDef[] = [
    {
        id: 'url-uppercase',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'URL has uppercase characters',
        description: 'The path or query has uppercase letters; URLs are case-sensitive, so this can create duplicates.',
        howToFix: 'Use lowercase URLs and redirect the uppercase versions.',
        scope: 'page',
        // Percent-encoding is written in uppercase hex by the URL parser, so escapes are removed before testing.
        check: urlCheck((u) => /[A-Z]/.test(pathAndSearch(u).replace(/%[0-9a-f]{2}/gi, '')) && null),
    },
    {
        id: 'url-underscores',
        category: 'urls',
        type: 'opportunity',
        priority: 'low',
        title: 'URL has underscores',
        description: 'The path has underscores; search engines treat hyphens, not underscores, as word separators.',
        howToFix: 'Use hyphens to separate words in URLs.',
        scope: 'page',
        check: urlCheck((u) => u.pathname.includes('_') && null),
    },
    {
        id: 'url-non-ascii',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'URL has non-ASCII characters',
        description: 'The URL has non-ASCII characters (percent-encoded, or a punycode hostname), which can be hard to share and link.',
        howToFix: 'Use ASCII characters in URLs where possible.',
        scope: 'page',
        check: urlCheck(
            (u) =>
                (/%[89a-f][0-9a-f]/i.test(pathAndSearch(u)) || u.hostname.split('.').some((l) => l.startsWith('xn--'))) && null,
        ),
    },
    {
        id: 'url-multiple-slashes',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'URL has multiple slashes',
        description: 'The path has consecutive slashes, often a sign of a broken relative link.',
        howToFix: 'Fix the links that produce the double slash, and redirect the URL to the single-slash version.',
        scope: 'page',
        check: urlCheck((u) => u.pathname.includes('//') && null),
    },
    {
        id: 'url-repetitive-path',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'Repetitive path segment',
        description: 'A path segment repeats, often a sign of a relative-link loop.',
        howToFix: 'Fix the links that build the repeated path.',
        scope: 'page',
        check: urlCheck((u) => {
            const seg = firstRepeatedSegment(u.pathname);
            return seg !== null && seg;
        }),
    },
    {
        id: 'url-parameters',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'URL has parameters',
        description: 'The URL has query parameters, which can create many crawlable versions of one page.',
        howToFix: 'Prefer clean URLs, and canonicalise parameter versions to the main URL.',
        scope: 'page',
        check: urlCheck((u) => u.search !== '' && null),
    },
    {
        id: 'url-spaces',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'URL has spaces',
        description: 'The URL has encoded or raw spaces, which make it hard to share and link.',
        howToFix: 'Replace spaces with hyphens.',
        scope: 'page',
        // The URL parser encodes raw spaces as %20, so a typed space is caught by the %20 test.
        check: urlCheck((u) => (u.pathname.includes('%20') || u.pathname.includes('+')) && null),
    },
    {
        id: 'url-too-long',
        category: 'urls',
        type: 'opportunity',
        priority: 'low',
        title: `URL over ${T.urlMaxChars} characters`,
        description: `The URL is longer than ${T.urlMaxChars} characters.`,
        howToFix: 'Use shorter, descriptive URLs.',
        scope: 'page',
        check: urlCheck((_u, p) => p.url.length > T.urlMaxChars && `${p.url.length} chars`),
    },
    {
        id: 'url-internal-search',
        category: 'urls',
        type: 'warning',
        priority: 'low',
        title: 'Internal search URL',
        description: 'The URL looks like an internal search results page, which wastes crawl budget and is thin content.',
        howToFix: 'Keep search pages out of the index with noindex, and avoid linking to them.',
        scope: 'page',
        check: urlCheck(
            (u) => (u.searchParams.has('q') || u.searchParams.has('s') || /\/search(\/|$)/i.test(u.pathname)) && null,
        ),
    },
];
