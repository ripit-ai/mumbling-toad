import { countOf, isHtmlOk, type CheckPage, type IssueDef } from './types.js';

/** The page URL's protocol (`http:`/`https:`), or null when it doesn't parse. */
function protocol(p: CheckPage): string | null {
    try {
        return new URL(p.url).protocol;
    } catch {
        return null;
    }
}

const isHttps = (p: CheckPage): boolean => protocol(p) === 'https:';
const isHttp = (p: CheckPage): boolean => protocol(p) === 'http:';
const positive = (n: number | null | undefined): n is number => n !== null && n !== undefined && n > 0;

export const SECURITY_ISSUES: IssueDef[] = [
    {
        id: 'security-http-url',
        category: 'security',
        type: 'issue',
        priority: 'high',
        title: 'HTTP URL',
        description: 'The page is served over plain HTTP, without encryption.',
        howToFix: 'Serve the site over HTTPS and redirect HTTP URLs to it.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && isHttp(p) && null,
    },
    {
        id: 'security-mixed-content',
        category: 'security',
        type: 'issue',
        priority: 'high',
        title: 'Mixed content',
        description: 'The HTTPS page loads resources over HTTP, which browsers may block or flag as insecure.',
        howToFix: 'Load every resource over HTTPS.',
        scope: 'page',
        check: (p) => {
            const n = p.mixedContent?.count;
            return isHtmlOk(p) && isHttps(p) && positive(n) && countOf(n, 'resource');
        },
    },
    {
        id: 'security-form-on-http',
        category: 'security',
        type: 'issue',
        priority: 'high',
        title: 'Form on HTTP page',
        description: 'The page has a form but is served over HTTP, so anything entered is sent unencrypted.',
        howToFix: 'Serve the page over HTTPS and post forms to HTTPS URLs.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && isHttp(p) && positive(p.insecureFormCount) && countOf(p.insecureFormCount, 'form'),
    },
    {
        id: 'security-form-to-http',
        category: 'security',
        type: 'issue',
        priority: 'high',
        title: 'Form posts to HTTP',
        description: 'A form on this HTTPS page submits to an HTTP URL, so anything entered is sent unencrypted.',
        howToFix: 'Change the form action to an HTTPS URL.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && isHttps(p) && positive(p.insecureFormCount) && countOf(p.insecureFormCount, 'form'),
    },
    {
        id: 'security-unsafe-blank',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Unsafe cross-origin target=_blank',
        description: 'Links open another site in a new tab without rel="noopener", letting that site control this tab.',
        howToFix: 'Add rel="noopener" (or "noreferrer") to links with target="_blank".',
        scope: 'page',
        check: (p) => isHtmlOk(p) && positive(p.unsafeBlankCount) && countOf(p.unsafeBlankCount, 'link'),
    },
    {
        id: 'security-protocol-relative',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Protocol-relative resource links',
        description: 'The page uses protocol-relative URLs (//host/path), which load over HTTP when the page does.',
        howToFix: 'Use absolute HTTPS URLs.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && positive(p.protocolRelativeCount) && countOf(p.protocolRelativeCount, 'URL'),
    },
    {
        id: 'security-missing-hsts',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Missing HSTS header',
        description: 'The HTTPS page has no Strict-Transport-Security header, so browsers may still try HTTP first.',
        howToFix: 'Send a Strict-Transport-Security header on HTTPS responses.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && isHttps(p) && p.security?.hsts === false && null,
    },
    {
        id: 'security-missing-csp',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Missing Content-Security-Policy',
        description: 'The page has no Content-Security-Policy header, which helps prevent cross-site scripting.',
        howToFix: 'Send a Content-Security-Policy header that allows only the sources the page needs.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.security?.csp === false && null,
    },
    {
        id: 'security-missing-x-content-type-options',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Missing X-Content-Type-Options',
        description: 'The page has no X-Content-Type-Options: nosniff header, so browsers may guess content types.',
        howToFix: 'Send X-Content-Type-Options: nosniff.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.security?.xContentTypeOptions === false && null,
    },
    {
        id: 'security-missing-x-frame-options',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Missing X-Frame-Options',
        description: 'The page has no X-Frame-Options header, so other sites can frame it (clickjacking).',
        howToFix: 'Send X-Frame-Options: DENY or SAMEORIGIN, or a CSP frame-ancestors directive.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.security?.xFrameOptions === false && null,
    },
    {
        id: 'security-missing-referrer-policy',
        category: 'security',
        type: 'warning',
        priority: 'low',
        title: 'Missing Referrer-Policy',
        description: 'The page has no Referrer-Policy header, so full URLs may leak to other sites.',
        howToFix: 'Send a Referrer-Policy header, such as strict-origin-when-cross-origin.',
        scope: 'page',
        check: (p) => isHtmlOk(p) && p.security?.referrerPolicy === false && null,
    },
];
