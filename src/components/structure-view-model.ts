/** Pure helpers for the Structure view: which rows show for the open folders, and how they read. */
import type { StructureEntry } from '../storage/structure.js';
import { sanitizeForTerminal } from '../utils.js';

/** Entries a folder shows; the rest are a key away, in the Pages view. */
export const MAX_FOLDER_ENTRIES = 500;

interface RowBase {
    /** Tells rows apart across refreshes. */
    key: string;
    depth: number;
    /** The folder it is in; null at the top. */
    parent: string | null;
}
export type StructureRow =
    | (RowBase & { kind: 'entry'; entry: StructureEntry; open: boolean; /** Of its folder's URLs, 0 to 1. */ share: number })
    | (RowBase & { kind: 'more'; parent: string; count: number });

export type ReadFolder = (folder: string | null) => { entries: StructureEntry[]; total: number };

/** An origin with this share of the URLs is the site; the others are where a redirect or two came from. */
const MAIN_ORIGIN_SHARE = 0.9;

/** The folders open at first: the origin, when there is only one that matters. */
export function startOpen(origins: readonly StructureEntry[]): Set<string> {
    const all = origins.reduce((n, o) => n + o.urls, 0);
    return new Set(origins.filter((o) => o.urls >= all * MAIN_ORIGIN_SHARE).map((o) => o.url));
}

const REFRESH_INTERVAL_MS = 10_000;

/** How long to wait before reading again during a crawl, which stands still meanwhile: reading takes at most a twentieth of the time. */
export const refreshInterval = (readMs: number): number => Math.max(REFRESH_INTERVAL_MS, 20 * readMs);

/** The rows under the open folders. Only folders that show are read. */
export function structureRows(read: ReadFolder, open: ReadonlySet<string>): StructureRow[] {
    const rows: StructureRow[] = [];
    const add = (folder: string | null, depth: number, parentUrls: number | null) => {
        const { entries, total } = read(folder);
        const all = parentUrls ?? entries.reduce((n, e) => n + e.urls, 0);
        for (const entry of entries) {
            const isOpen = entry.isFolder && open.has(entry.url);
            rows.push({
                kind: 'entry', key: `${entry.isFolder ? 'folder' : 'page'} ${entry.url}`, depth, parent: folder, entry, open: isOpen,
                share: all > 0 ? entry.urls / all : 0,
            });
            if (isOpen) add(entry.url, depth + 1, entry.urls);
        }
        if (folder !== null && total > entries.length) {
            rows.push({ kind: 'more', key: `more ${folder}`, depth, parent: folder, count: total - entries.length });
        }
    };
    add(null, 0, null);
    return rows;
}

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

/** A bar `width` columns wide, filled to `share`; anything above none shows. */
export function shareBar(share: number, width: number): string {
    const eighths = share <= 0 ? 0 : Math.max(1, Math.round(Math.min(1, share) * width * 8));
    return ('█'.repeat(Math.floor(eighths / 8)) + EIGHTHS[eighths % 8]!).padEnd(width);
}

const number = (n: number) => n.toLocaleString('en-US');

/** The cells of a row. Names come from crawled URLs: sanitized. */
export function formatStructureCells(row: StructureRow): { name: string; urls: string; indexable: string; issues: string; warnings: string } {
    const indent = '  '.repeat(row.depth);
    if (row.kind === 'more') return { name: `${indent}  … ${number(row.count)} more`, urls: '', indexable: '', issues: '', warnings: '' };
    const { entry } = row;
    const marker = !entry.isFolder ? ' ' : row.open ? '▾' : '▸';
    return {
        name: `${indent}${marker} ${sanitizeForTerminal(entry.name)}`,
        urls: number(entry.urls), indexable: number(entry.indexable), issues: number(entry.issues), warnings: number(entry.warnings),
    };
}

export type StructureColumn = 'share' | 'urls' | 'indexable' | 'issues' | 'warnings';

/** The columns beside the name that fit: the name keeps at least about 40 columns. */
export function visibleColumns(width: number): StructureColumn[] {
    if (width >= 95) return ['share', 'urls', 'indexable', 'issues', 'warnings'];
    if (width >= 80) return ['urls', 'indexable', 'issues', 'warnings'];
    return ['urls', 'issues', 'warnings'];
}

/** The two footer lines: the selected row's URL and what the keys do there. Sanitized. */
export function structureFooter(row: StructureRow | undefined): [string, string] {
    if (!row) return ['', ''];
    if (row.kind === 'more') return [sanitizeForTerminal(row.parent), 'Enter: show all its pages · ← up'];
    const url = sanitizeForTerminal(row.entry.url);
    if (!row.entry.isFolder) return [url, 'Enter: page details · ← up'];
    if (row.open) return [url, 'Enter: show its pages · → go in · ← close'];
    return [url, `Enter: show its pages · → open${row.parent === null ? '' : ' · ← up'}`];
}
