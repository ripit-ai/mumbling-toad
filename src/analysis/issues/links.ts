import { countOf, isHtmlOk, type IssueDef } from './types.js';

export const LINK_ISSUES: IssueDef[] = [
    {
        id: 'links-uncrawlable',
        category: 'links',
        type: 'warning',
        priority: 'medium',
        title: 'Uncrawlable links',
        description:
            'The page has links search engines can\'t follow: <a> without href, javascript: links, or onclick navigation. Pages reached only through them may never be found.',
        howToFix: 'Use <a href="…"> with a real URL for navigation; keep JavaScript for behaviour on top of it. The page detail lists examples.',
        scope: 'page',
        check: (p) => {
            const n = p.uncrawlableLinks?.count ?? 0;
            return isHtmlOk(p) && n > 0 && `${countOf(n, 'uncrawlable link')}`;
        },
    },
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
