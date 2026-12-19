import type { SocialTags } from '../../crawler/types.js';
import { canonicalTarget } from './canonicals.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

const TWITTER_CARDS = new Set(['summary', 'summary_large_image', 'app', 'player']);

/** The page's social tags when it is an indexable HTML 2xx page that has been checked for them, else null. */
function tags(p: CheckPage): SocialTags | null {
    return isHtmlOk(p) && p.isIndexable && p.social ? p.social : null;
}

/** `url` without its fragment, or null when it doesn't parse. */
function withoutFragment(url: string): string | null {
    try {
        const u = new URL(url);
        u.hash = '';
        return u.href;
    } catch {
        return null;
    }
}

const missing = (key: keyof SocialTags) => (p: CheckPage): null | false => {
    const t = tags(p);
    return t !== null && t[key] === '' && null;
};

const base = { category: 'social', scope: 'page' } as const;

export const SOCIAL_ISSUES: IssueDef[] = [
    {
        ...base,
        id: 'social-og-title-missing',
        type: 'opportunity',
        priority: 'medium',
        title: 'Open Graph title missing',
        description: 'The page has no og:title, so shares on social networks fall back to a guess at the title.',
        howToFix: 'Add <meta property="og:title" content="…"> to the head.',
        check: missing('ogTitle'),
    },
    {
        ...base,
        id: 'social-og-description-missing',
        type: 'opportunity',
        priority: 'medium',
        title: 'Open Graph description missing',
        description: 'The page has no og:description, so shares show no summary or a random snippet.',
        howToFix: 'Add <meta property="og:description" content="…"> to the head.',
        check: missing('ogDescription'),
    },
    {
        ...base,
        id: 'social-og-image-missing',
        type: 'opportunity',
        priority: 'medium',
        title: 'Open Graph image missing',
        description: 'The page has no og:image, so shares show no picture or one the network picks.',
        howToFix: 'Add <meta property="og:image" content="https://…"> with an absolute image URL (1200×630 works everywhere).',
        check: missing('ogImage'),
    },
    {
        ...base,
        id: 'social-og-url-missing',
        type: 'opportunity',
        priority: 'low',
        title: 'Open Graph URL missing',
        description: 'The page has no og:url, so shares of URL variants (parameters, tracking codes) are counted separately.',
        howToFix: 'Add <meta property="og:url" content="…"> with the canonical URL.',
        check: missing('ogUrl'),
    },
    {
        ...base,
        id: 'social-og-url-mismatch',
        type: 'warning',
        priority: 'low',
        title: 'Open Graph URL differs from canonical',
        description: "The og:url is not the page's canonical URL (or its own URL when it has none), so shares point elsewhere.",
        howToFix: 'Set og:url to the canonical URL.',
        check: (p) => {
            const t = tags(p);
            if (!t || !t.ogUrl) return false;
            // The canonical as declared may be relative: resolved against the page, as the canonical checks do.
            const target = withoutFragment(canonicalTarget(p) ?? p.url);
            return target !== null && withoutFragment(t.ogUrl) !== target && t.ogUrl;
        },
    },
    {
        ...base,
        id: 'social-twitter-card-missing',
        type: 'opportunity',
        priority: 'low',
        title: 'X (Twitter) card missing',
        description: 'The page has no twitter:card, so X shows a plain link instead of a card.',
        howToFix: 'Add <meta name="twitter:card" content="summary_large_image"> (or summary).',
        check: missing('twitterCard'),
    },
    {
        ...base,
        id: 'social-twitter-card-invalid',
        type: 'warning',
        priority: 'low',
        title: 'X (Twitter) card type invalid',
        description: 'The twitter:card value is not one X knows (summary, summary_large_image, app, player), so no card is shown.',
        howToFix: 'Use summary or summary_large_image.',
        check: (p) => {
            const t = tags(p);
            return t !== null && t.twitterCard !== '' && !TWITTER_CARDS.has(t.twitterCard) && t.twitterCard;
        },
    },
];
