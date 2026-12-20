import type { CheerioAPI } from 'cheerio';
import type { AccessibilityResult, AccessibilityViolation } from '../types.js';
import type { Extractor } from './index.js';

/** Samples kept per rule, and each sample's length cap. */
export const ACCESSIBILITY_SAMPLES = 3;
const MAX_SAMPLE = 150;

type Node = Parameters<CheerioAPI['contains']>[0];

/** The axe-core rules plain HTML can prove broken. Missing `alt` is left to the Images issues. */
export const STATIC_RULES = ['html-has-lang', 'link-name', 'button-name', 'label', 'select-name'] as const;

const UNSHOWN_TAGS = new Set(['template', 'noscript']);
const NOT_TEXT_FIELDS = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none/i;

export const sampleOf = (html: string): string => html.replace(/\s+/g, ' ').trim().slice(0, MAX_SAMPLE);

const filled = (value: string | undefined): boolean => value !== undefined && value.trim() !== '';

/** Whether the element names itself (`aria-label`, `aria-labelledby`, `title`). */
function namedByAttribute($: CheerioAPI, el: Node, ids: ReadonlyMap<string, Node>): boolean {
  const node = $(el);
  if (filled(node.attr('aria-label')) || filled(node.attr('title'))) return true;
  return (node.attr('aria-labelledby') ?? '').split(/\s+/).some((id) => {
    const target = ids.get(id);
    return target !== undefined && (filled($(target).text()) || filled($(target).attr('aria-label')));
  });
}

/** Whether the element's content gives it a name: text, or anything inside that names itself. Skips what `skip` says. */
function namedByContent($: CheerioAPI, el: Node, ids: ReadonlyMap<string, Node>, skip: ReadonlySet<string> = new Set()): boolean {
  if (!('children' in el)) return false;
  return el.children.some((child) => {
    if (child.type === 'text') return filled(child.data);
    if (!('tagName' in child)) return false;
    const tag = child.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || skip.has(tag) || UNSHOWN_TAGS.has(tag)) return false;
    const node = $(child);
    if (node.attr('aria-hidden') === 'true') return false;
    return filled(node.attr('alt')) || namedByAttribute($, child, ids) || namedByContent($, child, ids, skip);
  });
}

/**
 * Elements without an accessible name, and a page without a language: the part of axe-core's rules that markup
 * alone can prove. Anything that could be a name counts as one, and elements hidden in the markup are skipped, so a
 * hit is a real problem (unless a stylesheet hides the element). axe-core's own result replaces this one.
 */
export const accessibilityExtractor: Extractor<{ accessibility: AccessibilityResult }> = {
  id: 'accessibility',
  extract: ({ $ }) => {
    const found = new Map<string, AccessibilityViolation>();
    const report = (rule: (typeof STATIC_RULES)[number], el?: Node) => {
      let violation = found.get(rule);
      if (!violation) found.set(rule, (violation = { rule, count: 0, samples: [] }));
      violation.count++;
      if (el && violation.samples.length < ACCESSIBILITY_SAMPLES) violation.samples.push(sampleOf($.html(el)));
    };

    const ids = new Map<string, Node>();
    for (const el of $('[id]').toArray()) if (!ids.has($(el).attr('id')!)) ids.set($(el).attr('id')!, el);
    /** Ids that a label with a name points to. */
    const labelled = new Set<string>();
    for (const el of $('label[for]').toArray()) if (namedByContent($, el, ids)) labelled.add($(el).attr('for')!);

    // Each element's answer is kept: pages can hold thousands of links under the same deep ancestors.
    const unshown = new Map<Node, boolean>();
    const isUnshown = (el: Node): boolean => {
      const path: Node[] = [];
      let at: Node | null = el;
      let answer = false;
      while (at && 'tagName' in at) {
        const known = unshown.get(at);
        if (known !== undefined) {
          answer = known;
          break;
        }
        path.push(at);
        const node = $(at);
        if (UNSHOWN_TAGS.has(at.tagName.toLowerCase()) || node.attr('hidden') !== undefined || node.attr('aria-hidden') === 'true' ||
          DISPLAY_NONE.test(node.attr('style') ?? '')) {
          answer = true;
          break;
        }
        at = at.parent as Node | null;
      }
      for (const seen of path) unshown.set(seen, answer);
      return answer;
    };
    const inNamedLabel = (el: Node) => {
      const label = $(el).closest('label').get(0);
      return label !== undefined && namedByContent($, label, ids, new Set(['select', 'textarea']));
    };
    const fieldNamed = (el: Node) => namedByAttribute($, el, ids) || labelled.has($(el).attr('id') ?? '') || inNamedLabel(el);

    if (!filled($('html').attr('lang'))) report('html-has-lang');
    for (const el of $('a[href], button, input, textarea, select').toArray()) {
      const tag = el.tagName.toLowerCase();
      const node = $(el);
      if (isUnshown(el)) continue;
      if (tag === 'a' || tag === 'button') {
        if (tag === 'a' && node.attr('role') !== undefined && node.attr('role') !== 'link') continue;
        if (!namedByAttribute($, el, ids) && !namedByContent($, el, ids)) report(tag === 'a' ? 'link-name' : 'button-name', el);
      } else if (tag === 'select') {
        if (!fieldNamed(el)) report('select-name', el);
      } else if (!NOT_TEXT_FIELDS.has((node.attr('type') ?? '').trim().toLowerCase())) {
        if (!filled(node.attr('placeholder')) && !fieldNamed(el)) report('label', el);
      }
    }
    return { accessibility: { engine: 'html', violations: STATIC_RULES.flatMap((rule) => found.get(rule) ?? []) } };
  },
};
