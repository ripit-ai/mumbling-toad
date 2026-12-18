import { describe, expect, it } from 'vitest';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import { formatIssueCells, issueFooter, issueRows } from './issues-view-model.js';

describe('issueRows', () => {
    it('keeps known ids with a count, sorted by priority, type, count desc, title', () => {
        const rows = issueRows(
            new Map([['url-parameters', 3], ['response-4xx', 1], ['title-missing', 5], ['nope', 9], ['h1-missing', 0]]),
        );
        expect(rows.map((r) => r.def.id)).toEqual(['title-missing', 'response-4xx', 'url-parameters']);
        expect(rows.map((r) => r.count)).toEqual([5, 1, 3]);
    });

    it('breaks a count tie by title', () => {
        const rows = issueRows(new Map([['title-missing', 2], ['response-4xx', 2]]));
        expect(rows.map((r) => r.def.id)).toEqual(['response-4xx', 'title-missing']);
    });

    it('is empty with no counts', () => {
        expect(issueRows(new Map())).toEqual([]);
    });
});

describe('issueFooter', () => {
    it('is two empty lines with no selection', () => {
        expect(issueFooter(undefined)).toEqual(['', '']);
    });

    it('shows the description and how to fix it', () => {
        const def = ISSUE_BY_ID.get('response-4xx')!;
        const footer = issueFooter({ def, count: 1 });
        expect(footer[0]).toBe(def.description);
        expect(footer[1].startsWith('Fix: ')).toBe(true);
        expect(footer[1]).toBe(`Fix: ${def.howToFix}`);
    });
});

describe('formatIssueCells', () => {
    it('labels type, priority and category, and counts URLs', () => {
        const def = ISSUE_BY_ID.get('response-4xx')!;
        expect(formatIssueCells({ def, count: 12 })).toEqual({
            type: 'Issue',
            priority: 'High',
            category: 'Response codes',
            issue: '4xx client error',
            urls: '12',
        });
    });
});
