import { compileRules } from '../crawler/custom-rules.js';
import type { CrawlOptions } from '../crawler/types.js';
import type { CustomFilter } from '../storage/custom.js';

export interface CustomColumn {
    name: string;
    kind: 'contains' | '!contains' | 'extraction';
}

/** One column per rule, searches first; none when the options' rules don't compile. */
export function customColumns(options: Pick<CrawlOptions, 'customSearch' | 'customExtraction'>): CustomColumn[] {
    try {
        const { search, extraction } = compileRules(options);
        return [
            ...search.map((r): CustomColumn => ({ name: r.name, kind: r.negate ? '!contains' : 'contains' })),
            ...extraction.map((r): CustomColumn => ({ name: r.name, kind: 'extraction' })),
        ];
    } catch {
        return [];
    }
}

/** A cell: a search as `found (3)` / `missing` (`ok` for a `!contains` with no match), an extraction as stored. */
export function customCell(column: CustomColumn, value: string | number | undefined): string {
    if (value === undefined) return '';
    if (column.kind === 'extraction') return String(value);
    if (typeof value !== 'number') return '?';
    if (value > 0) return `found (${value})`;
    return column.kind === 'contains' ? 'missing' : 'ok';
}

export function customFilterFor(column: CustomColumn): CustomFilter {
    return { name: column.name, hit: column.kind === 'contains' ? 'count>0' : column.kind === '!contains' ? 'count=0' : 'non-empty' };
}
