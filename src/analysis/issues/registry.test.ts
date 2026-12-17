import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeNewPage } from '../../test-support/pages.js';
import { compareIssues, ISSUE_BY_ID, ISSUES, runPageChecks } from './registry.js';
import type { IssueDef } from './types.js';

describe('issue registry', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('has unique ids, text for every def, checks only on page scope', () => {
        for (const d of ISSUES) {
            expect(d.title, d.id).not.toBe('');
            expect(d.description, d.id).not.toBe('');
            expect(d.howToFix, d.id).not.toBe('');
            expect(d.scope === 'page', d.id).toBe(typeof d.check === 'function');
        }
        expect(ISSUE_BY_ID.size).toBe(ISSUES.length);
    });

    it('orders by priority, type, then title', () => {
        const def = (id: string, priority: IssueDef['priority'], type: IssueDef['type']): IssueDef => ({
            id,
            category: 'titles',
            type,
            priority,
            title: id,
            description: 'd',
            howToFix: 'f',
            scope: 'analysis',
        });
        const sorted = [def('low-info', 'low', 'info'), def('high-warning', 'high', 'warning'), def('high-issue', 'high', 'issue')].sort(
            compareIssues,
        );
        expect(sorted.map((d) => d.id)).toEqual(['high-issue', 'high-warning', 'low-info']);
    });

    it('orders equal priority and type by title', () => {
        const base = { category: 'titles', type: 'issue', priority: 'low', description: 'd', howToFix: 'f', scope: 'analysis' } as const;
        const sorted = [
            { ...base, id: 'b', title: 'B' },
            { ...base, id: 'a', title: 'A' },
        ].sort(compareIssues);
        expect(sorted.map((d) => d.id)).toEqual(['a', 'b']);
    });

    it('treats a throwing check as no hit', () => {
        const page = makeNewPage('https://e.com/a', { title: '' });
        expect(runPageChecks(page).some((h) => h.issueId === 'title-missing')).toBe(true);
        const def = ISSUE_BY_ID.get('title-missing')!;
        vi.spyOn(def, 'check').mockImplementation(() => {
            throw new Error('boom');
        });
        expect(runPageChecks(page).some((h) => h.issueId === 'title-missing')).toBe(false);
    });
});
