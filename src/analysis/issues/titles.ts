import { charCount, lengthDetail, normalizeText, pixelWidth } from './pixel-width.js';
import { THRESHOLDS as T } from './thresholds.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

const title = (p: CheckPage): string => p.title.trim();
const px = (p: CheckPage): number => pixelWidth(title(p), T.titleFontPx);
const detail = (p: CheckPage): string => lengthDetail(title(p), T.titleFontPx);

export const TITLE_ISSUES: IssueDef[] = [
    {
        id: 'title-missing',
        category: 'titles',
        type: 'issue',
        priority: 'high',
        title: 'Title missing',
        description: 'The page has no <title>, or an empty one.',
        howToFix: 'Add a unique, descriptive <title> to the page.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && title(p) === '' && null,
    },
    {
        id: 'title-duplicate',
        category: 'titles',
        type: 'opportunity',
        priority: 'medium',
        title: 'Duplicate title',
        description: 'Another indexable page has the same title, ignoring case and whitespace.',
        howToFix: 'Give each page a title that describes its own content.',
        scope: 'analysis',
    },
    {
        id: 'title-too-long',
        category: 'titles',
        type: 'opportunity',
        priority: 'medium',
        title: `Title over ${T.titleMaxChars} characters`,
        description: `The title is longer than ${T.titleMaxChars} characters and may be truncated in search results.`,
        howToFix: `Shorten the title to ${T.titleMaxChars} characters or fewer.`,
        scope: 'page',
        check: (p) => isHtmlOk(p) && charCount(title(p)) > T.titleMaxChars && detail(p),
    },
    {
        id: 'title-too-short',
        category: 'titles',
        type: 'opportunity',
        priority: 'medium',
        title: `Title under ${T.titleMinChars} characters`,
        description: `The title is shorter than ${T.titleMinChars} characters and may not describe the page well.`,
        howToFix: `Expand the title to at least ${T.titleMinChars} characters.`,
        scope: 'page',
        check: (p) => {
            const n = charCount(title(p));
            return isHtmlOk(p) && n > 0 && n < T.titleMinChars && detail(p);
        },
    },
    {
        id: 'title-too-wide',
        category: 'titles',
        type: 'opportunity',
        priority: 'medium',
        title: `Title over ${T.titleMaxPx} pixels`,
        description: `The title is wider than ${T.titleMaxPx} pixels at ${T.titleFontPx} px Arial and may be truncated in search results.`,
        howToFix: `Shorten the title so it fits within ${T.titleMaxPx} pixels.`,
        scope: 'page',
        check: (p) => isHtmlOk(p) && px(p) > T.titleMaxPx && detail(p),
    },
    {
        id: 'title-too-narrow',
        category: 'titles',
        type: 'opportunity',
        priority: 'low',
        title: `Title under ${T.titleMinPx} pixels`,
        description: `The title is narrower than ${T.titleMinPx} pixels at ${T.titleFontPx} px Arial and leaves room unused in search results.`,
        howToFix: `Expand the title to at least ${T.titleMinPx} pixels.`,
        scope: 'page',
        check: (p) => {
            const w = px(p);
            return isHtmlOk(p) && w > 0 && w < T.titleMinPx && detail(p);
        },
    },
    {
        id: 'title-same-as-h1',
        category: 'titles',
        type: 'opportunity',
        priority: 'low',
        title: 'Title same as H1',
        description: 'The title and the first H1 are identical, ignoring case and whitespace.',
        howToFix: 'Vary the title and H1 to target related phrases.',
        scope: 'page',
        check: (p) => {
            const t = normalizeText(p.title);
            return isHtmlOk(p) && t !== '' && t === normalizeText(p.h1) && null;
        },
    },
    {
        id: 'title-multiple',
        category: 'titles',
        type: 'issue',
        priority: 'medium',
        title: 'Multiple titles',
        description: 'The page has more than one <title> element.',
        howToFix: 'Remove the extra <title> elements so the page has exactly one.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && (p.titleCount ?? 0) > 1 && `${p.titleCount} titles`,
    },
    {
        id: 'title-outside-head',
        category: 'titles',
        type: 'issue',
        priority: 'high',
        title: 'Title outside head',
        description: 'A <title> element appears outside <head>, where search engines may ignore it.',
        howToFix: 'Move the <title> element into the <head>.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.titleOutsideHead === true && null,
    },
];
