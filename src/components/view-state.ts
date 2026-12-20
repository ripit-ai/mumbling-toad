import { COLUMN_DEFINITIONS } from '../constants.js';
import { isDefaultQuery, type PageQuery, type SortKey, type StatusClass } from '../storage/page-query.js';

/** The app's top-level views, on the keys `1` to `6`. */
export type View = 'pages' | 'issues' | 'images' | 'custom' | 'compare' | 'structure';

export type QuickFilter =
    | 'all' | '2xx' | '3xx' | '4xx' | '5xx' | 'no-response' | 'indexable' | 'non-indexable' | 'html' | 'non-html';

/** The `F` menu, in spec order. */
export const QUICK_FILTERS: readonly { id: QuickFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: '2xx', label: '2xx' },
    { id: '3xx', label: '3xx' },
    { id: '4xx', label: '4xx' },
    { id: '5xx', label: '5xx' },
    { id: 'no-response', label: 'No response' },
    { id: 'indexable', label: 'Indexable' },
    { id: 'non-indexable', label: 'Non-indexable' },
    { id: 'html', label: 'HTML' },
    { id: 'non-html', label: 'Non-HTML' },
];

import type { ExportChoice } from '../export/index.js';
export type { ExportChoice };

/** The `E` menu. */
export const EXPORT_CHOICES: readonly { id: ExportChoice; label: string }[] = [
    { id: 'pages', label: 'Full pages CSV + JSON' },
    { id: 'issues', label: 'All issues CSV' },
    { id: 'images', label: 'Images CSV' },
    { id: 'sitemaps', label: 'Sitemaps CSV' },
    { id: 'xml-sitemap', label: 'XML sitemap (indexable pages)' },
    { id: 'broken-links', label: 'Broken links CSV' },
    { id: 'redirects', label: 'Redirect chains CSV' },
    { id: 'issues-summary', label: 'Issues summary (Markdown)' },
    { id: 'custom', label: 'Custom search and extraction CSV' },
    { id: 'accessibility', label: 'Accessibility CSV' },
    { id: 'structure', label: 'Site structure (HTML)' },
    { id: 'graphml', label: 'Link graph (GraphML)' },
    { id: 'spelling', label: 'Spelling CSV' },
];

/** The flash after `e` in Pages: the row count is named when the query filters or sorts. */
export function pagesExportMessage(fileName: string, q: PageQuery, total: number): string {
    if (isDefaultQuery(q)) return `Exported to ${fileName}`;
    return `Exported ${total} ${total === 1 ? 'row' : 'rows'} to ${fileName}`;
}

/** What `S` cycles through: every table column, in COLUMN_DEFINITIONS order, whether or not it is in view. */
export const SORT_KEYS: readonly SortKey[] = COLUMN_DEFINITIONS.map((c) => c.key as SortKey);

const STATUS_LABELS: Record<StatusClass, string> = { '2xx': '2xx', '3xx': '3xx', '4xx': '4xx', '5xx': '5xx', none: 'No response' };

/** `q` without the keys listed. */
function omit(q: PageQuery, ...keys: (keyof PageQuery)[]): PageQuery {
    const out = { ...q };
    for (const k of keys) delete out[k];
    return out;
}

/** Quick filters stack, one per dimension (status class, indexability, HTML); `all` clears the quick filters only. */
export function applyQuickFilter(q: PageQuery, f: QuickFilter): PageQuery {
    switch (f) {
        case 'all':
            return omit(q, 'statusClass', 'indexable', 'html');
        case 'no-response':
            return { ...q, statusClass: 'none' };
        case 'indexable':
        case 'non-indexable':
            return { ...q, indexable: f === 'indexable' };
        case 'html':
        case 'non-html':
            return { ...q, html: f === 'html' };
        default:
            return { ...q, statusClass: f };
    }
}

/** `S`: crawl order → col₁ ↑ → col₁ ↓ → col₂ ↑ → … → crawl order. */
export function nextSort(q: PageQuery, keys: readonly SortKey[] = SORT_KEYS): PageQuery {
    const base = omit(q, 'sort', 'dir');
    const i = q.sort === undefined || q.sort === 'seq' ? -1 : keys.indexOf(q.sort);
    if (i === -1) return keys.length > 0 ? { ...base, sort: keys[0], dir: 'asc' } : base;
    if (q.dir !== 'desc') return { ...base, sort: keys[i], dir: 'desc' };
    return i + 1 < keys.length ? { ...base, sort: keys[i + 1], dir: 'asc' } : base;
}

/** `x`: clears the search, the quick filters, and the issue and image filters; keeps the sort. */
export function clearFilters(q: PageQuery): PageQuery {
    return omit(q, 'search', 'statusClass', 'indexable', 'html', 'issueId', 'imageUrl', 'folder');
}

/** Follow only makes sense when new rows land at the end: ascending crawl order (filters are fine). */
export function canFollow(q: PageQuery): boolean {
    return (q.sort === undefined || q.sort === 'seq') && q.dir !== 'desc';
}

/** The active filters, for the tab line: status, indexability, HTML, search, issue, image. Not sanitized. */
export function filterChain(q: PageQuery, issueTitle: (id: string) => string): string[] {
    const chain: string[] = [];
    if (q.statusClass !== undefined) chain.push(STATUS_LABELS[q.statusClass]);
    if (q.indexable !== undefined) chain.push(q.indexable ? 'Indexable' : 'Non-indexable');
    if (q.html !== undefined) chain.push(q.html ? 'HTML' : 'Non-HTML');
    if (q.search !== undefined && q.search.trim() !== '') chain.push(`"${q.search}"`);
    if (q.issueId !== undefined) chain.push(issueTitle(q.issueId));
    if (q.imageUrl !== undefined) chain.push(`Image ${q.imageUrl}`);
    if (q.folder !== undefined) {
        // A folder goes by its path, which is what there is room for; an origin by itself.
        const path = q.folder.replace(/^[^/]*:\/\/[^/]*/, '');
        chain.push(`In ${path === '/' ? q.folder : path}`);
    }
    return chain;
}

/** `Title ↓`; null in (ascending) crawl order. */
export function sortLabel(q: PageQuery): string | null {
    const arrow = q.dir === 'desc' ? '↓' : '↑';
    if (q.sort === undefined || q.sort === 'seq') return q.dir === 'desc' ? `Crawl order ${arrow}` : null;
    const label = COLUMN_DEFINITIONS.find((c) => c.key === q.sort)?.label ?? q.sort;
    return `${label} ${arrow}`;
}

const VIEW_KEYS: ReadonlyMap<string, View> = new Map([
    ['1', 'pages'], ['2', 'issues'], ['3', 'images'], ['4', 'custom'], ['5', 'compare'], ['6', 'structure'],
]);
export function viewForKey(input: string): View | null {
    return VIEW_KEYS.get(input) ?? null;
}

/** One keystroke in a one-line text input: backspace/delete drop the last character; control input is ignored. */
export function editLine(value: string, input: string, key: { backspace?: boolean; delete?: boolean }): string {
    if (key.backspace || key.delete) return Array.from(value).slice(0, -1).join('');
    // eslint-disable-next-line no-control-regex
    if (input === '' || /[\u0000-\u001f\u007f-\u009f]/.test(input)) return value;
    return value + input;
}
