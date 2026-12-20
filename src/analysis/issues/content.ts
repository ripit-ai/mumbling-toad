import type { SpellingResult } from '../../crawler/types.js';
import { THRESHOLDS as T } from './thresholds.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

/** Titles and H1s of error pages served with a 2xx status. */
const SOFT_404 = /\b(404|not found|page (cannot|can't|could not) be found|no longer (available|exists)|does ?n[o']t exist)\b/i;

const soft404 = (p: CheckPage): string | false => {
    if (!isHtmlOk(p) || p.statusCode === null || p.statusCode < 200 || p.statusCode >= 300) return false;
    if (SOFT_404.test(p.title)) return `title: ${p.title}`;
    if (SOFT_404.test(p.h1)) return `H1: ${p.h1}`;
    return false;
};

const DETAIL_WORDS = 5;
const spellingDetail = ({ words, total }: SpellingResult): string => {
    const shown = words.slice(0, DETAIL_WORDS).map((w) => w.word).join(', ');
    return total > DETAIL_WORDS ? `${shown} +${total - DETAIL_WORDS}` : shown;
};

export const CONTENT_ISSUES: IssueDef[] = [
    {
        id: 'content-exact-duplicate',
        category: 'content',
        type: 'issue',
        priority: 'medium',
        title: 'Exact duplicate content',
        description: 'The page has the same content text as other indexable pages (navigation and footer ignored).',
        howToFix: 'Make each page unique, or point duplicates at one version with a canonical, a redirect or noindex.',
        scope: 'analysis',
    },
    {
        id: 'content-near-duplicate',
        category: 'content',
        type: 'warning',
        priority: 'medium',
        title: 'Near duplicate content',
        description: `The page's content text is at least ${T.nearDuplicateSimilarity * 100}% similar to other indexable pages.`,
        howToFix: 'Differentiate the content, merge the pages, or canonicalise them to one version.',
        scope: 'analysis',
    },
    {
        id: 'content-low',
        category: 'content',
        type: 'opportunity',
        priority: 'medium',
        title: 'Low content',
        description: `The indexable page has fewer than ${T.lowContentWords} words.`,
        howToFix: 'Add useful content, or merge thin pages, or keep them out of the index.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.isIndexable && p.wordCount < T.lowContentWords && `${p.wordCount} words`,
    },
    {
        id: 'content-lorem-ipsum',
        category: 'content',
        type: 'issue',
        priority: 'medium',
        title: 'Lorem ipsum placeholder',
        description: 'The page content contains "lorem ipsum" placeholder text.',
        howToFix: 'Replace the placeholder with the real content.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.loremIpsum === true && null,
    },
    {
        id: 'content-soft-404',
        category: 'content',
        type: 'warning',
        priority: 'high',
        title: 'Soft 404',
        description: 'The page answers 200 but its title or H1 says it was not found.',
        howToFix: 'Return a 404 or 410 status for missing pages, or a 301 to a relevant replacement.',
        scope: 'page',
        check: soft404,
    },
    {
        id: 'content-spelling',
        category: 'content',
        // A warning: names and jargon look like mistakes, and --fail-on counts only issues.
        type: 'warning',
        priority: 'low',
        title: 'Possible spelling mistakes',
        description: 'The text has words that are in no dictionary. Mistakes make a page look careless, but names and jargon show up here too.',
        howToFix: 'Correct the mistakes, and add names and jargon to Ignored words in Options. The Spelling CSV lists every word once.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && !!p.spelling && p.spelling.total > 0 && spellingDetail(p.spelling),
    },
];
