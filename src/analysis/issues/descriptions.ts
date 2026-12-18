import { charCount, lengthDetail, pixelWidth } from './pixel-width.js';
import { THRESHOLDS as T } from './thresholds.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

const description = (p: CheckPage): string => p.metaDescription.trim();
const detail = (p: CheckPage): string => lengthDetail(description(p), T.descriptionFontPx);

export const DESCRIPTION_ISSUES: IssueDef[] = [
    {
        id: 'description-missing',
        category: 'descriptions',
        type: 'opportunity',
        priority: 'low',
        title: 'Meta description missing',
        description: 'The page has no meta description, or an empty one.',
        howToFix: 'Add a meta description that summarizes the page.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && description(p) === '' && null,
    },
    {
        id: 'description-duplicate',
        category: 'descriptions',
        type: 'opportunity',
        priority: 'low',
        title: 'Duplicate meta description',
        description: 'Another indexable page has the same meta description, ignoring case and whitespace.',
        howToFix: 'Write a meta description specific to each page.',
        scope: 'analysis',
    },
    {
        id: 'description-too-long',
        category: 'descriptions',
        type: 'opportunity',
        priority: 'low',
        title: `Meta description over ${T.descriptionMaxChars} characters`,
        description: `The meta description is longer than ${T.descriptionMaxChars} characters and may be truncated in search results.`,
        howToFix: `Shorten the meta description to ${T.descriptionMaxChars} characters or fewer.`,
        scope: 'page',
        check: (p) => isHtmlOk(p) && charCount(description(p)) > T.descriptionMaxChars && detail(p),
    },
    {
        id: 'description-too-short',
        category: 'descriptions',
        type: 'opportunity',
        priority: 'low',
        title: `Meta description under ${T.descriptionMinChars} characters`,
        description: `The meta description is shorter than ${T.descriptionMinChars} characters and may not summarize the page well.`,
        howToFix: `Expand the meta description to at least ${T.descriptionMinChars} characters.`,
        scope: 'page',
        check: (p) => {
            const n = charCount(description(p));
            return isHtmlOk(p) && n > 0 && n < T.descriptionMinChars && detail(p);
        },
    },
    {
        id: 'description-too-wide',
        category: 'descriptions',
        type: 'opportunity',
        priority: 'low',
        title: `Meta description over ${T.descriptionMaxPx} pixels`,
        description: `The meta description is wider than ${T.descriptionMaxPx} pixels at ${T.descriptionFontPx} px Arial and may be truncated in search results.`,
        howToFix: `Shorten the meta description so it fits within ${T.descriptionMaxPx} pixels.`,
        scope: 'page',
        check: (p) => isHtmlOk(p) && pixelWidth(description(p), T.descriptionFontPx) > T.descriptionMaxPx && detail(p),
    },
    {
        id: 'description-multiple',
        category: 'descriptions',
        type: 'issue',
        priority: 'medium',
        title: 'Multiple meta descriptions',
        description: 'The page has more than one meta description element.',
        howToFix: 'Remove the extra meta descriptions so the page has exactly one.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && (p.metaDescriptionCount ?? 0) > 1 && `${p.metaDescriptionCount} descriptions`,
    },
    {
        id: 'description-outside-head',
        category: 'descriptions',
        type: 'issue',
        priority: 'high',
        title: 'Meta description outside head',
        description: 'A meta description appears outside <head>, where search engines may ignore it.',
        howToFix: 'Move the meta description into the <head>.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.metaDescriptionOutsideHead === true && null,
    },
];
