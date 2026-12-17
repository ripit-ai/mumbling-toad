import { resolveHttpUrl } from '../../utils.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

/** The URL the page declares canonical: first HTML canonical, else the header, else the stored canonical. null when none resolves. */
export function canonicalTarget(p: CheckPage): string | null {
    const raw = (p.canonicals?.[0] ?? p.canonicalHeader ?? p.canonical) || '';
    return raw === '' ? null : resolveHttpUrl(raw, p.url);
}

/** Every canonical the page declares (HTML, then header), resolved; unresolvable ones dropped. */
const resolvedCanonicals = (p: CheckPage): string[] =>
    [...(p.canonicals ?? []), ...(p.canonicalHeader ? [p.canonicalHeader] : [])]
        .map((c) => resolveHttpUrl(c, p.url))
        .filter((c): c is string => c !== null);

const ABSOLUTE = /^https?:\/\//i;

export const CANONICAL_ISSUES: IssueDef[] = [
    {
        id: 'canonical-missing',
        category: 'canonicals',
        type: 'warning',
        priority: 'low',
        title: 'Canonical missing',
        description: 'The page declares no canonical URL, in HTML or in an HTTP Link header.',
        howToFix: 'Add a <link rel="canonical"> pointing at the preferred URL, usually the page itself.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.canonicals !== null && p.canonicals.length === 0 && p.canonicalHeader === null && null,
    },
    {
        id: 'canonical-self',
        category: 'canonicals',
        type: 'info',
        priority: 'low',
        title: 'Self-referencing canonical',
        description: 'The canonical URL is the page itself.',
        howToFix: 'No action needed.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && canonicalTarget(p) === p.url && null,
    },
    {
        id: 'canonical-canonicalised',
        category: 'canonicals',
        type: 'warning',
        priority: 'medium',
        title: 'Canonicalised',
        description: 'The canonical URL points at a different page, so this page is unlikely to be indexed.',
        howToFix: 'Check the canonical is intended, and link to the canonical URL rather than this one.',
        scope: 'page',
        check: (p) => {
            const target = canonicalTarget(p);
            return isHtmlOk(p) && target !== null && target !== p.url && target;
        },
    },
    {
        id: 'canonical-multiple-conflicting',
        category: 'canonicals',
        type: 'issue',
        priority: 'high',
        title: 'Multiple conflicting canonicals',
        description: 'The page declares more than one different canonical URL, so search engines may ignore them all.',
        howToFix: 'Keep a single canonical, in either the HTML or the HTTP header.',
        scope: 'page',
        check: (p) => {
            const n = new Set(resolvedCanonicals(p)).size;
            return isHtmlOk(p) && n > 1 && `${n} canonicals`;
        },
    },
    {
        id: 'canonical-relative',
        category: 'canonicals',
        type: 'warning',
        priority: 'low',
        title: 'Relative canonical',
        description: 'The canonical uses a relative URL, which is easy to resolve wrongly.',
        howToFix: 'Use an absolute URL, including the protocol and hostname.',
        scope: 'page',
        check: (p) => {
            const rel = p.canonicals?.find((c) => !ABSOLUTE.test(c));
            return isHtmlOk(p) && rel !== undefined && rel;
        },
    },
    {
        id: 'canonical-outside-head',
        category: 'canonicals',
        type: 'issue',
        priority: 'high',
        title: 'Canonical outside head',
        description: 'A canonical link appears outside <head>, where search engines ignore it.',
        howToFix: 'Move the canonical <link> into the <head>.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.canonicalOutsideHead === true && null,
    },
    {
        id: 'canonical-header',
        category: 'canonicals',
        type: 'info',
        priority: 'low',
        title: 'Canonical in HTTP header',
        description: 'The page declares a canonical in an HTTP Link header.',
        howToFix: 'No action needed; make sure it agrees with any HTML canonical.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.canonicalHeader !== null && p.canonicalHeader,
    },
    {
        id: 'canonical-header-mismatch',
        category: 'canonicals',
        type: 'issue',
        priority: 'high',
        title: 'HTTP and HTML canonicals differ',
        description: 'The canonical in the HTTP Link header differs from the first HTML canonical.',
        howToFix: 'Make the header and HTML canonicals point at the same URL, or keep only one.',
        scope: 'page',
        check: (p) => {
            const header = p.canonicalHeader;
            const first = p.canonicals?.[0];
            const html = first ? resolveHttpUrl(first, p.url) : null;
            return isHtmlOk(p) && header !== null && html !== null && resolveHttpUrl(header, p.url) !== html && header;
        },
    },
    {
        id: 'canonical-target-non-indexable',
        category: 'canonicals',
        type: 'issue',
        priority: 'high',
        title: 'Non-indexable canonical',
        description: 'The canonical URL is not indexable: it does not answer 200, or it is noindex.',
        howToFix: 'Point the canonical at an indexable page that answers 200.',
        scope: 'analysis',
    },
    {
        id: 'canonical-chain',
        category: 'canonicals',
        type: 'warning',
        priority: 'medium',
        title: 'Canonical chain',
        description: 'The canonical URL declares its own canonical, pointing somewhere else.',
        howToFix: 'Point the canonical straight at the final canonical URL.',
        scope: 'analysis',
    },
    {
        id: 'canonical-unlinked',
        category: 'canonicals',
        type: 'warning',
        priority: 'low',
        title: 'Unlinked canonical',
        description: 'No crawled page links to the canonical URL.',
        howToFix: 'Link to the canonical URL from internal pages, instead of the canonicalised one.',
        scope: 'analysis',
    },
];
