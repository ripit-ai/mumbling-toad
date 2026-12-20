import { formatSize } from '../../utils.js';
import { THRESHOLDS as T } from './thresholds.js';
import type { CheckPage, IssueDef } from './types.js';

const base = { category: 'performance', type: 'warning', priority: 'medium', scope: 'page' } as const;

/** Judged by status, not `isHtmlOk`: a redirect can be slow, and a page whose render failed was still fetched. */
const statusIn = (p: CheckPage, min: number, max: number): boolean => p.statusCode !== null && p.statusCode >= min && p.statusCode <= max;

// Warnings, not issues: speed varies between runs, and --fail-on counts only issues.
export const PERFORMANCE_ISSUES: IssueDef[] = [
    {
        ...base,
        id: 'performance-slow-response',
        title: 'Slow server response',
        description:
            'The server took over 1 second to start answering. Slow responses hold up visitors and can reduce how much search engines crawl.',
        howToFix:
            'Cache the page, speed up its database queries or backend calls, or serve it from a CDN. Re-crawl to confirm: one slow answer can be a passing load spike.',
        check: (p) => p.ttfbMs !== null && p.ttfbMs > T.slowTtfbMs && statusIn(p, 200, 399) && `${p.ttfbMs} ms`,
    },
    {
        ...base,
        id: 'performance-large-html',
        title: 'Large HTML',
        description:
            'The HTML is over 2 MB uncompressed. Googlebot reads only the first 2 MB, so content and links past that are ignored.',
        howToFix: 'Move inline scripts, styles, data and base64 images into separate files, and paginate long lists.',
        check: (p) => p.htmlBytes !== null && p.htmlBytes > T.htmlMaxBytes && statusIn(p, 200, 299) && formatSize(p.htmlBytes),
    },
];
