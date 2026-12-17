import type { DirectiveSet } from '../../crawler/types.js';
import type { CheckPage, IssueDef } from './types.js';

/** Directives that apply to every crawler; null on rows that were not measured. */
const all = (p: CheckPage): DirectiveSet | null => p.directives?.all ?? null;

export const DIRECTIVE_ISSUES: IssueDef[] = [
    {
        id: 'directive-noindex',
        category: 'directives',
        type: 'warning',
        priority: 'high',
        title: 'Noindex',
        description: 'A robots directive for all crawlers tells search engines not to index the page.',
        howToFix: 'Remove the noindex directive if the page should appear in search results.',
        scope: 'page',
        check: (p) => all(p)?.noindex === true && null,
    },
    {
        id: 'directive-nofollow',
        category: 'directives',
        type: 'warning',
        priority: 'medium',
        title: 'Nofollow',
        description: 'A robots directive for all crawlers tells search engines not to follow the links on the page.',
        howToFix: 'Remove the nofollow directive if the page links should pass signals.',
        scope: 'page',
        check: (p) => all(p)?.nofollow === true && null,
    },
    {
        id: 'directive-none',
        category: 'directives',
        type: 'info',
        priority: 'low',
        title: 'Robots none',
        description: 'The page uses the "none" directive, which means noindex and nofollow.',
        howToFix: 'Remove "none" if the page should be indexed or its links followed.',
        scope: 'page',
        check: (p) => all(p)?.none === true && null,
    },
    {
        id: 'directive-nosnippet',
        category: 'directives',
        type: 'warning',
        priority: 'low',
        title: 'Nosnippet',
        description: 'The page asks search engines not to show a text snippet in results.',
        howToFix: 'Remove nosnippet unless hiding the snippet is intended.',
        scope: 'page',
        check: (p) => all(p)?.nosnippet === true && null,
    },
    {
        id: 'directive-noarchive',
        category: 'directives',
        type: 'info',
        priority: 'low',
        title: 'Noarchive',
        description: 'The page asks search engines not to show a cached copy.',
        howToFix: 'No action needed unless the directive is unintended.',
        scope: 'page',
        check: (p) => all(p)?.noarchive === true && null,
    },
    {
        id: 'directive-noimageindex',
        category: 'directives',
        type: 'info',
        priority: 'low',
        title: 'Noimageindex',
        description: 'The page asks search engines not to index its images.',
        howToFix: 'Remove noimageindex if the images should appear in image search.',
        scope: 'page',
        check: (p) => all(p)?.noimageindex === true && null,
    },
    {
        id: 'directive-unavailable-after',
        category: 'directives',
        type: 'warning',
        priority: 'low',
        title: 'Unavailable after date',
        description: 'The page asks search engines to drop it from results after a date.',
        howToFix: 'Remove unavailable_after if the page should stay in search results.',
        scope: 'page',
        check: (p) => {
            const date = all(p)?.unavailableAfter ?? null;
            return date !== null && date;
        },
    },
    {
        id: 'directive-noindex-header-only',
        category: 'directives',
        type: 'warning',
        priority: 'medium',
        title: 'Noindex only in X-Robots-Tag',
        description: 'The noindex comes only from the X-Robots-Tag HTTP header, which is easy to miss when reading the HTML.',
        howToFix: 'Check the server or CDN configuration that sets the header, and remove it if the page should be indexed.',
        scope: 'page',
        check: (p) =>
            p.indexabilityReasons.includes('X-Robots-Tag noindex') && !p.indexabilityReasons.includes('noindex meta tag') && null,
    },
];
