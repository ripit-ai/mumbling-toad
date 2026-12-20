import { describe, expect, it } from 'vitest';
import type { StructureEntry } from '../storage/structure.js';
import { formatStructureCells, refreshInterval, shareBar, startOpen, structureFooter, structureRows, visibleColumns } from './structure-view-model.js';

const entry = (url: string, urls = 1, over: Partial<StructureEntry> = {}): StructureEntry => {
    const name = url.replace(/\/$/, '').split('/').pop()! + (url.endsWith('/') ? '/' : '');
    return { url, name, isFolder: url.endsWith('/'), urls, indexable: urls, issues: 0, warnings: 0, ...over };
};
const O = 'https://e.com/';
const tree: Record<string, { entries: StructureEntry[]; total: number }> = {
    '': { entries: [entry(O, 10, { name: O })], total: 1 },
    [O]: { entries: [entry(`${O}blog/`, 8), entry(`${O}about`)], total: 4 },
    [`${O}blog/`]: { entries: [entry(`${O}blog/1`)], total: 1 },
};
const children = (folder: string | null) => tree[folder ?? ''] ?? { entries: [], total: 0 };
const lines = (open: string[]) => structureRows(children, new Set(open)).map((r) => {
    const { name } = formatStructureCells(r);
    return `${name}`;
});

describe('structureRows', () => {
    it('shows what open folders hold, indented, and how much was left out', () => {
        expect(lines([])).toEqual(['▸ https://e.com/']);
        expect(lines([O])).toEqual(['▾ https://e.com/', '  ▸ blog/', '    about', '    … 2 more']);
        expect(lines([O, `${O}blog/`])).toEqual(['▾ https://e.com/', '  ▾ blog/', '      1', '    about', '    … 2 more']);
        // An open folder in a closed one stays hidden.
        expect(lines([`${O}blog/`])).toEqual(['▸ https://e.com/']);
    });
    it('gives every row a key of its own, its parent and its share', () => {
        const rows = structureRows(children, new Set([O, `${O}blog/`]));
        expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
        expect(rows.map((r) => r.parent)).toEqual([null, O, `${O}blog/`, O, O]);
        expect(rows.map((r) => (r.kind === 'entry' ? r.share : null))).toEqual([1, 0.8, 1 / 8, 0.1, null]);
    });
    it('opens the only origin to begin with', () => {
        expect([...startOpen(tree['']!.entries)]).toEqual([O]);
        expect([...startOpen([entry(O), entry('http://e.com/')])]).toEqual([]);
        expect([...startOpen([])]).toEqual([]);
        // A start URL that redirects to another host leaves an origin with one URL.
        expect([...startOpen([entry(O, 50), entry('http://e.com/')])]).toEqual([O]);
        expect([...startOpen([entry(O, 50), entry('https://shop.e.com/', 40)])]).toEqual([]);
    });
});

describe('refreshInterval', () => {
    it('reads again every 10 seconds, less often when reading takes long', () => {
        expect(refreshInterval(0)).toBe(10_000);
        expect(refreshInterval(300)).toBe(10_000);
        expect(refreshInterval(3_000)).toBe(60_000);
    });
});

describe('structure cells', () => {
    it('draws a share in eighths, and something for anything above none', () => {
        expect(shareBar(1, 4)).toBe('████');
        expect(shareBar(0.5, 4)).toBe('██  ');
        expect(shareBar(0.28, 4)).toBe('█▏  ');
        expect(shareBar(0.0001, 4)).toBe('▏   ');
        expect(shareBar(0, 4)).toBe('    ');
    });
    it('groups digits, and keeps control characters off the screen', () => {
        const [row] = structureRows(() => ({ entries: [entry('https://e.com/\u001b[2J/', 12345, { issues: 4321 })], total: 1 }), new Set());
        expect(formatStructureCells(row!)).toMatchObject({ urls: '12,345', indexable: '12,345', issues: '4,321', warnings: '0' });
        expect(formatStructureCells(row!).name).not.toContain('\u001b');
    });
    it('drops the bar, then Indexable, as room runs out', () => {
        expect(visibleColumns(120)).toEqual(['share', 'urls', 'indexable', 'issues', 'warnings']);
        expect(visibleColumns(84)).toEqual(['urls', 'indexable', 'issues', 'warnings']);
        expect(visibleColumns(70)).toEqual(['urls', 'issues', 'warnings']);
    });
    it('explains the selected row', () => {
        const rows = structureRows(children, new Set([O]));
        expect(structureFooter(rows[1])).toEqual([`${O}blog/`, 'Enter: show its pages · → open · ← up']);
        expect(structureFooter(rows[0])).toEqual([O, 'Enter: show its pages · → go in · ← close']);
        expect(structureFooter(rows[2])).toEqual([`${O}about`, 'Enter: page details · ← up']);
        expect(structureFooter(rows[3])).toEqual([O, 'Enter: show all its pages · ← up']);
        expect(structureFooter(undefined)).toEqual(['', '']);
    });
});
