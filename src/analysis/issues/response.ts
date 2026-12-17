import type { CheckPage, IssueDef } from './types.js';

const MAX_ERROR_CHARS = 120;

const inRange = (p: CheckPage, min: number, max: number): boolean =>
    p.statusCode !== null && p.statusCode >= min && p.statusCode <= max;

export const RESPONSE_ISSUES: IssueDef[] = [
    {
        id: 'response-blocked-robots',
        category: 'response',
        type: 'warning',
        priority: 'medium',
        title: 'Blocked by robots.txt',
        description: 'robots.txt disallows this URL, so it was not fetched and search engines cannot crawl it.',
        howToFix: 'If the page should be crawled, allow it in robots.txt; otherwise remove internal links to it.',
        scope: 'page',
        check: (p) => p.fetchStatus === 'blocked-robots' && null,
    },
    {
        id: 'response-no-response',
        category: 'response',
        type: 'issue',
        priority: 'high',
        title: 'No response',
        description: 'The request failed or the page could not be rendered, so no usable response came back.',
        howToFix: 'Check that the server is up, the hostname resolves and the page loads in a browser.',
        scope: 'page',
        check: (p) =>
            (p.fetchStatus === 'network-error' || p.fetchStatus === 'render-error') &&
            (p.errorMessage ? p.errorMessage.slice(0, MAX_ERROR_CHARS) : null),
    },
    {
        id: 'response-3xx',
        category: 'response',
        type: 'warning',
        priority: 'low',
        title: '3xx redirect',
        description: 'The URL answers with a redirect, which costs an extra request and dilutes link signals.',
        howToFix: 'Link straight to the final URL instead of the redirecting one.',
        scope: 'page',
        check: (p) => inRange(p, 300, 399) && `${p.statusCode} → ${p.redirectUrl ?? '(no target)'}`,
    },
    {
        id: 'response-4xx',
        category: 'response',
        type: 'issue',
        priority: 'high',
        title: '4xx client error',
        description: 'The URL answers with a client error, such as 404 Not Found or 410 Gone.',
        howToFix: 'Restore the page, redirect it to a relevant page, or remove links to it.',
        scope: 'page',
        check: (p) => inRange(p, 400, 499) && `${p.statusCode}`,
    },
    {
        id: 'response-5xx',
        category: 'response',
        type: 'issue',
        priority: 'high',
        title: '5xx server error',
        description: 'The URL answers with a server error, so neither users nor search engines can see the page.',
        howToFix: 'Check the server logs and fix the error; re-crawl to confirm it was not temporary.',
        scope: 'page',
        check: (p) => p.statusCode !== null && p.statusCode >= 500 && `${p.statusCode}`,
    },
    {
        id: 'response-redirect-chain',
        category: 'response',
        type: 'warning',
        priority: 'medium',
        title: 'Redirect chain',
        description: 'The URL redirects more than once before reaching its final page.',
        howToFix: 'Redirect the first URL straight to the final one, and update links to point there.',
        scope: 'analysis',
    },
    {
        id: 'response-redirect-loop',
        category: 'response',
        type: 'issue',
        priority: 'high',
        title: 'Redirect loop',
        description: 'The redirects starting at this URL lead back to a URL already in the chain, so no page is ever reached.',
        howToFix: 'Fix the redirect rules so the chain ends at a page that answers 200.',
        scope: 'analysis',
    },
    {
        id: 'response-redirect-non-indexable',
        category: 'response',
        type: 'warning',
        priority: 'medium',
        title: 'Redirect to non-indexable page',
        description: 'The URL redirects to a final page that is not indexable.',
        howToFix: 'Redirect to an indexable page, or make the final page indexable.',
        scope: 'analysis',
    },
];
