import { charCount } from './pixel-width.js';
import { THRESHOLDS as T } from './thresholds.js';
import { isHtmlOk, type IssueDef } from './types.js';

export const HEADING_ISSUES: IssueDef[] = [
    {
        id: 'h1-missing',
        category: 'headings',
        type: 'issue',
        priority: 'medium',
        title: 'H1 missing',
        description: 'The page has no H1, or an empty one.',
        howToFix: 'Add one H1 that states the main topic of the page.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.h1.trim() === '' && null,
    },
    {
        id: 'h1-duplicate',
        category: 'headings',
        type: 'opportunity',
        priority: 'low',
        title: 'Duplicate H1',
        description: 'Another indexable page has the same first H1, ignoring case and whitespace.',
        howToFix: 'Give each page an H1 that describes its own content.',
        scope: 'analysis',
    },
    {
        id: 'h1-too-long',
        category: 'headings',
        type: 'opportunity',
        priority: 'low',
        title: `H1 over ${T.h1MaxChars} characters`,
        description: `The first H1 is longer than ${T.h1MaxChars} characters.`,
        howToFix: `Shorten the H1 to ${T.h1MaxChars} characters or fewer.`,
        scope: 'page',
        check: (p) => {
            const n = charCount(p.h1.trim());
            return isHtmlOk(p) && n > T.h1MaxChars && `${n} chars`;
        },
    },
    {
        id: 'h1-multiple',
        category: 'headings',
        type: 'warning',
        priority: 'low',
        title: 'Multiple H1s',
        description: 'The page has more than one H1.',
        howToFix: 'Keep one H1 and demote the others to lower heading levels.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && (p.h1Count ?? 0) > 1 && `${p.h1Count} H1s`,
    },
    {
        id: 'h1-not-first',
        category: 'headings',
        type: 'warning',
        priority: 'low',
        title: 'H1 not the first heading',
        description: 'The page has an H1, but a lower-level heading comes before it.',
        howToFix: 'Make the H1 the first heading on the page.',
        scope: 'page',
        check: (p) =>
            isHtmlOk(p) &&
            (p.h1Count ?? 0) > 0 &&
            p.firstHeadingLevel !== null &&
            p.firstHeadingLevel !== 1 &&
            `first is H${p.firstHeadingLevel}`,
    },
    {
        id: 'h2-missing',
        category: 'headings',
        type: 'warning',
        priority: 'low',
        title: 'H2 missing',
        description: 'The page has no H2 headings to structure its content.',
        howToFix: 'Add H2 headings for the main sections of the page.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.h2Count === 0 && null,
    },
    {
        id: 'h2-duplicate',
        category: 'headings',
        type: 'opportunity',
        priority: 'low',
        title: 'Duplicate H2',
        description: 'Another indexable page has the same first H2, ignoring case and whitespace.',
        howToFix: 'Give each page H2s that describe its own sections.',
        scope: 'analysis',
    },
    {
        id: 'h2-too-long',
        category: 'headings',
        type: 'opportunity',
        priority: 'low',
        title: `H2 over ${T.h2MaxChars} characters`,
        description: `The first H2 is longer than ${T.h2MaxChars} characters.`,
        howToFix: `Shorten the H2 to ${T.h2MaxChars} characters or fewer.`,
        scope: 'page',
        check: (p) => {
            if (p.h2 === null) return false;
            const n = charCount(p.h2.trim());
            return isHtmlOk(p) && n > T.h2MaxChars && `${n} chars`;
        },
    },
    {
        id: 'h2-multiple',
        category: 'headings',
        type: 'opportunity',
        priority: 'low',
        title: 'Multiple H2s',
        description: 'The page has more than one H2.',
        howToFix: 'Check that the H2s form a clear outline; several H2s are often fine.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && (p.h2Count ?? 0) > 1 && `${p.h2Count} H2s`,
    },
];
