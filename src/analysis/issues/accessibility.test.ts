import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { AccessibilityResult } from '../../crawler/types.js';
import { makeNewPage } from '../../test-support/pages.js';
import { ACCESSIBILITY_ISSUES, wcagCriteria } from './accessibility.js';
import { AXE_RULES } from './axe-rules.js';
import { runPageChecks } from './registry.js';

const CHECKED = new Set(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice']);
/** Reported by the crawler itself, or about frames, which aren't checked. */
const LEFT_OUT = new Set(['document-title', 'page-has-heading-one', 'frame-tested']);

const HEADER = `/**
 * The axe-core rules a crawl checks. Generated from axe-core by accessibility.test.ts, so that listing them needn't
 * load axe-core itself. \`wcag\` is null for a best practice.
 */
export interface AxeRule {
    id: string;
    impact: string;
    help: string;
    description: string;
    wcag: string | null;
    url: string;
}

export const AXE_RULES: readonly AxeRule[] = `;

const accessibility = (...rules: string[]): AccessibilityResult => ({
    engine: 'axe', violations: rules.map((rule) => ({ rule, count: 2, samples: ['<a href="/x">', '<a href="/y">'] })),
});
const hits = (over: Parameters<typeof makeNewPage>[1]) =>
    runPageChecks(makeNewPage('https://e.com/', over)).filter((h) => h.issueId.startsWith('a11y-'));

describe('accessibility issues', () => {
    // After an axe-core upgrade, `vitest run src/analysis/issues/accessibility.test.ts -u` rewrites the table.
    it('has the rules of the installed axe-core', async () => {
        const impacts = new Map((axe as unknown as { _audit: { rules: { id: string; impact: string }[] } })._audit.rules.map((r) => [r.id, r.impact]));
        const rules = axe.getRules()
            .filter((r) => r.tags.some((t) => CHECKED.has(t)) && !r.tags.includes('experimental') && !r.tags.includes('deprecated') && !LEFT_OUT.has(r.ruleId))
            .map((r) => ({
                id: r.ruleId, impact: impacts.get(r.ruleId), help: r.help, description: r.description,
                wcag: wcagCriteria(r.tags), url: r.helpUrl.replace(/\?.*$/, ''),
            }));
        expect(rules.length).toBeGreaterThan(80);
        await expect(`${HEADER}${JSON.stringify(rules, null, 4)};\n`).toMatchFileSnapshot('./axe-rules.ts');
        expect(AXE_RULES).toEqual(rules);
    });

    it('reads WCAG criteria from axe\u2019s tags', () => {
        expect(wcagCriteria(['cat.color', 'wcag2aa', 'wcag143'])).toBe('1.4.3 (AA)');
        expect(wcagCriteria(['wcag2a', 'wcag244', 'wcag412'])).toBe('2.4.4, 4.1.2 (A)');
        expect(wcagCriteria(['wcag21aa', 'wcag1412'])).toBe('1.4.12 (AA)');
        expect(wcagCriteria(['cat.semantics', 'best-practice'])).toBeNull();
    });

    it('makes each rule an issue whose priority follows its impact', () => {
        const of = (rule: string) => {
            const { type, priority, category } = ACCESSIBILITY_ISSUES.find((d) => d.id === `a11y-${rule}`)!;
            return [category, type, priority];
        };
        expect(of('label')).toEqual(['accessibility', 'issue', 'high']);
        expect(of('color-contrast')).toEqual(['accessibility', 'issue', 'medium']);
        expect(of('meta-viewport')).toEqual(['accessibility', 'issue', 'low']);
        // A best practice is never more than a suggestion, whatever its impact.
        expect(of('tabindex')).toEqual(['accessibility', 'opportunity', 'low']);
        const contrast = ACCESSIBILITY_ISSUES.find((d) => d.id === 'a11y-color-contrast')!;
        expect(contrast.description).toContain('WCAG 1.4.3 (AA)');
        expect(contrast.howToFix).toMatch(/https:\/\/dequeuniversity\.com\/rules\/axe\/[\d.]+\/color-contrast$/);
    });

    it('hits for the rules a page breaks, with the number of elements and the first one', () => {
        expect(hits({ accessibility: accessibility('label', 'color-contrast', 'not-a-rule') })).toEqual([
            { issueId: 'a11y-color-contrast', detail: '2 elements: <a href="/x">' },
            { issueId: 'a11y-label', detail: '2 elements: <a href="/x">' },
        ]);
    });

    it('has no hits for error pages and pages that weren\u2019t checked', () => {
        expect(hits({ accessibility: accessibility('label'), fetchStatus: 'http-error', statusCode: 404 })).toEqual([]);
        expect(hits({ accessibility: null })).toEqual([]);
    });
});
