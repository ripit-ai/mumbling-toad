/** Pure helpers for the Issues view: which issues show, in what order, and how a row and its footer read. */
import { CATEGORY_LABELS, ISSUE_BY_ID } from '../analysis/issues/registry.js';
import type { IssueDef, IssuePriority, IssueType } from '../analysis/issues/types.js';

export interface IssueRow {
    def: IssueDef;
    /** Pages with the issue. */
    count: number;
}

const PRIORITY_ORDER: Record<IssuePriority, number> = { high: 0, medium: 1, low: 2 };
const TYPE_ORDER: Record<IssueType, number> = { issue: 0, warning: 1, opportunity: 2, info: 3 };

/** One row per known issue id with a count above 0: by priority, then type, then count (most first), then title. */
export function issueRows(counts: Map<string, number>): IssueRow[] {
    const rows: IssueRow[] = [];
    for (const [id, count] of counts) {
        const def = ISSUE_BY_ID.get(id);
        if (def && count > 0) rows.push({ def, count });
    }
    return rows.sort(
        (a, b) =>
            PRIORITY_ORDER[a.def.priority] - PRIORITY_ORDER[b.def.priority] ||
            TYPE_ORDER[a.def.type] - TYPE_ORDER[b.def.type] ||
            b.count - a.count ||
            a.def.title.localeCompare(b.def.title),
    );
}

/** The two footer lines under the table: the selected issue's description and how to fix it. */
export function issueFooter(row: IssueRow | undefined): [string, string] {
    if (!row) return ['', ''];
    return [row.def.description, `Fix: ${row.def.howToFix}`];
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The cells of an issue row. Registry text only, so nothing here needs sanitizing. */
export function formatIssueCells(row: IssueRow): { type: string; priority: string; category: string; issue: string; urls: string } {
    return {
        type: capitalize(row.def.type),
        priority: capitalize(row.def.priority),
        category: CATEGORY_LABELS[row.def.category],
        issue: row.def.title,
        urls: String(row.count),
    };
}
