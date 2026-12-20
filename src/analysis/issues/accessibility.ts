import { AXE_RULES } from './axe-rules.js';
import { countOf, isHtmlOk, type IssueDef, type IssuePriority } from './types.js';

/** The success criteria in axe's tags (`wcag143` is 1.4.3, `wcag21aa` the level), or null. */
export function wcagCriteria(tags: readonly string[]): string | null {
    const level = tags.map((t) => /^wcag2\d?(a{1,2})$/.exec(t)?.[1]).find((l) => l !== undefined);
    if (level === undefined) return null;
    const criteria = tags.flatMap((t) => {
        const m = /^wcag(\d)(\d)(\d+)$/.exec(t);
        return m ? [`${m[1]}.${m[2]}.${m[3]}`] : [];
    });
    return `${criteria.join(', ')} (${level.toUpperCase()})`.trim();
}

/** The issue for an axe rule. */
export const accessibilityIssueId = (rule: string): string => `a11y-${rule}`;

const PRIORITY: Record<string, IssuePriority> = { critical: 'high', serious: 'medium' };

export const ACCESSIBILITY_ISSUES: IssueDef[] = AXE_RULES.map((rule) => ({
    id: accessibilityIssueId(rule.id),
    category: 'accessibility',
    type: rule.wcag === null ? 'opportunity' : 'issue',
    priority: rule.wcag === null ? 'low' : (PRIORITY[rule.impact] ?? 'low'),
    title: rule.help,
    description: `${rule.description.replace(/\.$/, '')}. ${rule.wcag === null ? 'A best practice, not a WCAG requirement.' : `WCAG ${rule.wcag}.`}`,
    howToFix: `See ${rule.url}`,
    scope: 'page',
    check: (p) => {
        const violation = isHtmlOk(p) && p.accessibility?.violations.find((v) => v.rule === rule.id);
        if (!violation) return false;
        const elements = countOf(violation.count, 'element');
        return violation.samples[0] === undefined ? elements : `${elements}: ${violation.samples[0]}`;
    },
}));
