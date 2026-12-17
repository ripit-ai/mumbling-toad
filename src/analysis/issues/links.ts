import type { IssueDef } from './types.js';

export const LINK_ISSUES: IssueDef[] = [
    {
        id: 'links-to-broken',
        category: 'links',
        type: 'issue',
        priority: 'high',
        title: 'Internal links to broken pages',
        description: 'The page links to internal URLs that answer with a 4xx or 5xx error.',
        howToFix: 'Update or remove the links, or fix the broken target pages.',
        scope: 'analysis',
    },
    {
        id: 'links-to-redirect',
        category: 'links',
        type: 'warning',
        priority: 'low',
        title: 'Internal links to redirects',
        description: 'The page links to internal URLs that redirect.',
        howToFix: 'Point the links at the final URLs.',
        scope: 'analysis',
    },
];
