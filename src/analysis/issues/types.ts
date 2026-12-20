import type { AuditFields, NewPage } from '../../crawler/types.js';

export type IssueCategory =
    | 'response'
    | 'links'
    | 'images'
    | 'sitemaps'
    | 'titles'
    | 'descriptions'
    | 'headings'
    | 'canonicals'
    | 'directives'
    | 'urls'
    | 'security'
    | 'architecture'
    | 'content'
    | 'social'
    | 'hreflang'
    | 'structured'
    | 'performance'
    | 'accessibility';
export type IssueType = 'issue' | 'warning' | 'opportunity' | 'info';
export type IssuePriority = 'high' | 'medium' | 'low';

/** The page fields checks read: shared by `NewPage` (crawl writes) and `PageData` (analysis re-checks). */
export type CheckPage = Pick<
    NewPage,
    | 'url'
    | 'statusCode'
    | 'fetchStatus'
    | 'errorMessage'
    | 'contentType'
    | 'ttfbMs'
    | 'htmlBytes'
    | 'crawlDepth'
    | 'title'
    | 'metaDescription'
    | 'h1'
    | 'wordCount'
    | 'canonical'
    | 'redirectUrl'
    | 'isIndexable'
    | 'indexabilityReasons'
    | keyof AuditFields
>;

export interface IssueDef {
    id: string;
    category: IssueCategory;
    type: IssueType;
    priority: IssuePriority;
    title: string;
    description: string;
    howToFix: string;
    scope: 'page' | 'analysis';
    /** Page scope only: a detail string or null for a hit ("hit, no detail"), false for no hit. */
    check?: (page: CheckPage) => string | null | false;
}

export interface IssueHit {
    issueId: string;
    detail: string | null;
}

export interface AnalysisHit extends IssueHit {
    urlId: number;
}

/** Content checks apply only to pages fetched as HTML with a 2xx response. */
export const isHtmlOk = (p: CheckPage): boolean => p.fetchStatus === 'ok';

/** A count detail such as `1 form` or `3 forms`. */
export const countOf = (n: number, singular: string, plural = `${singular}s`): string => `${n} ${n === 1 ? singular : plural}`;
