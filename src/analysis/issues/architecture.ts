import { THRESHOLDS as T } from './thresholds.js';
import { isHtmlOk, type IssueDef } from './types.js';

export const ARCHITECTURE_ISSUES: IssueDef[] = [
    {
        id: 'arch-depth',
        category: 'architecture',
        type: 'warning',
        priority: 'low',
        title: `Crawl depth over ${T.maxCrawlDepth}`,
        description: `The page is more than ${T.maxCrawlDepth} clicks from the start page.`,
        howToFix: 'Link to the page from higher in the site, such as category pages or navigation.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.crawlDepth > T.maxCrawlDepth && `depth ${p.crawlDepth}`,
    },
    {
        id: 'arch-single-inlink',
        category: 'architecture',
        type: 'opportunity',
        priority: 'low',
        title: 'Only one internal inlink',
        description: 'Only one other page links to this page.',
        howToFix: 'Add internal links from related pages.',
        scope: 'analysis',
    },
    {
        id: 'arch-orphan',
        category: 'architecture',
        type: 'warning',
        priority: 'medium',
        title: 'No internal inlinks',
        description: 'No crawled page links to this page; it was found only through a redirect or a canonical.',
        howToFix: 'Link to the page from relevant pages, or remove it if it is no longer needed.',
        scope: 'analysis',
    },
];
