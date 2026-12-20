import { ACCESSIBILITY_ISSUES } from './accessibility.js';
import { ARCHITECTURE_ISSUES } from './architecture.js';
import { CANONICAL_ISSUES } from './canonicals.js';
import { CONTENT_ISSUES } from './content.js';
import { DESCRIPTION_ISSUES } from './descriptions.js';
import { DIRECTIVE_ISSUES } from './directives.js';
import { HEADING_ISSUES } from './headings.js';
import { HREFLANG_ISSUES } from './hreflang.js';
import { IMAGE_ISSUES } from './images.js';
import { LINK_ISSUES } from './links.js';
import { PERFORMANCE_ISSUES } from './performance.js';
import { RESPONSE_ISSUES } from './response.js';
import { SECURITY_ISSUES } from './security.js';
import { SITEMAP_ISSUES } from './sitemaps.js';
import { SOCIAL_ISSUES } from './social.js';
import { STRUCTURED_ISSUES } from './structured.js';
import { TITLE_ISSUES } from './titles.js';
import type { CheckPage, IssueCategory, IssueDef, IssueHit, IssuePriority, IssueType } from './types.js';
import { URL_ISSUES } from './urls.js';

export { isHtmlOk } from './types.js';

/** Every issue, by category in `IssueCategory` order. */
export const ISSUES: readonly IssueDef[] = [
    ...RESPONSE_ISSUES,
    ...LINK_ISSUES,
    ...IMAGE_ISSUES,
    ...SITEMAP_ISSUES,
    ...TITLE_ISSUES,
    ...DESCRIPTION_ISSUES,
    ...HEADING_ISSUES,
    ...CANONICAL_ISSUES,
    ...DIRECTIVE_ISSUES,
    ...URL_ISSUES,
    ...SECURITY_ISSUES,
    ...ARCHITECTURE_ISSUES,
    ...CONTENT_ISSUES,
    ...SOCIAL_ISSUES,
    ...HREFLANG_ISSUES,
    ...STRUCTURED_ISSUES,
    ...PERFORMANCE_ISSUES,
    ...ACCESSIBILITY_ISSUES,
];

export const ISSUE_BY_ID: ReadonlyMap<string, IssueDef> = new Map(ISSUES.map((d) => [d.id, d]));

export const CATEGORY_LABELS: Record<IssueCategory, string> = {
    response: 'Response codes',
    links: 'Links',
    images: 'Images',
    sitemaps: 'Sitemaps',
    titles: 'Page titles',
    descriptions: 'Meta descriptions',
    headings: 'Headings',
    canonicals: 'Canonicals',
    directives: 'Directives',
    urls: 'URLs',
    security: 'Security',
    architecture: 'Architecture',
    content: 'Content',
    social: 'Social',
    hreflang: 'Hreflang',
    structured: 'Structured data',
    performance: 'Performance',
    accessibility: 'Accessibility',
};

const PAGE_ISSUES = ISSUES.filter((d) => d.scope === 'page');

/** Run every page-scope check. A check that throws counts as no hit, so one bad check can't block a page write. */
export function runPageChecks(page: CheckPage): IssueHit[] {
    const hits: IssueHit[] = [];
    for (const def of PAGE_ISSUES) {
        let result: string | null | false;
        try {
            result = def.check ? def.check(page) : false;
        } catch {
            result = false;
        }
        if (result !== false) hits.push({ issueId: def.id, detail: result });
    }
    return hits;
}

const PRIORITY_ORDER: Record<IssuePriority, number> = { high: 0, medium: 1, low: 2 };
const TYPE_ORDER: Record<IssueType, number> = { issue: 0, warning: 1, opportunity: 2, info: 3 };

/** Orders by priority (high first), then type (issue, warning, opportunity, info), then title. */
export function compareIssues(a: IssueDef, b: IssueDef): number {
    return (
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
        TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
        a.title.localeCompare(b.title)
    );
}
