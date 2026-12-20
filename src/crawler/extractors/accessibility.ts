import type { CheerioAPI } from 'cheerio';
import type { AccessibilityResult, AccessibilityViolation } from '../types.js';
import type { Extractor } from './index.js';

/** Samples kept per rule, and each sample's length cap. */
export const ACCESSIBILITY_SAMPLES = 3;
const MAX_SAMPLE = 150;

/** The axe-core rules plain HTML can prove broken. Missing `alt` is left to the Images issues. */
export const STATIC_RULES = ['html-has-lang', 'link-name', 'button-name', 'label', 'select-name'] as const;

type AnyNode = Parameters<CheerioAPI['contains']>[0];

/** What one element's check needs to know, worked out once for the whole page. */
interface Seen {
  attribs: Record<string, string>;
  tag: string;
  node: AnyNode;
  children: Seen[];
  /** Hidden by its own markup or an ancestor's. */
  hidden: boolean;
  /** The nearest `<label>` around it. */
  label: Seen | null;
  /** It holds text of its own. */
  ownText: boolean;
  /** There is text somewhere in it. */
  hasText: boolean;
  /** Its content gives it a name: text, or anything inside that names itself. */
  named: boolean;
  /** The same, leaving out what form fields hold (a select's options don't name its label). */
  namedOutsideFields: boolean;
}

const NAMELESS_TAGS = new Set(['script', 'style', 'template', 'noscript']);
const NOT_TEXT_FIELDS = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none/i;

export const sampleOf = (html: string): string => html.replace(/\s+/g, ' ').trim().slice(0, MAX_SAMPLE);

/** cheerio's serializer recurses, so it can't write out elements nested thousands deep. */
function htmlOf($: CheerioAPI, el: Seen): string {
  try {
    return sampleOf($.html(el.node));
  } catch {
    return `<${el.tag}>`;
  }
}

const filled = (value: string | undefined): boolean => value !== undefined && value.trim() !== '';

/** The page's elements, parents before children. Loops, not recursion: a page can nest thousands deep. */
function walk(root: AnyNode): Seen[] {
  const out: Seen[] = [];
  const open: { node: AnyNode; parent: Seen | null }[] = [{ node: root, parent: null }];
  while (open.length > 0) {
    const { node, parent } = open.pop()!;
    let at = parent;
    if ('attribs' in node) {
      const { attribs } = node;
      const tag = node.tagName.toLowerCase();
      at = {
        attribs, tag, node, children: [],
        hidden: parent?.hidden === true || tag === 'template' || tag === 'noscript' || attribs['hidden'] !== undefined ||
          attribs['aria-hidden'] === 'true' || DISPLAY_NONE.test(attribs['style'] ?? ''),
        label: parent?.tag === 'label' ? parent : (parent?.label ?? null),
        ownText: false, hasText: false, named: false, namedOutsideFields: false,
      };
      parent?.children.push(at);
      out.push(at);
    }
    if (!('children' in node)) continue;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i]!;
      if (child.type !== 'text') open.push({ node: child, parent: at });
      else if (at && !at.ownText) at.ownText = filled(child.data);
    }
  }
  return out;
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
    const report = (rule: (typeof STATIC_RULES)[number], el?: Seen) => {
      let violation = found.get(rule);
      if (!violation) found.set(rule, (violation = { rule, count: 0, samples: [] }));
      violation.count++;
      if (el && violation.samples.length < ACCESSIBILITY_SAMPLES) violation.samples.push(htmlOf($, el));
    };

    const elements = walk($.root().get(0)!);
    const ids = new Map<string, Seen>();
    for (const el of elements) {
      const { id } = el.attribs;
      if (id !== undefined && !ids.has(id)) ids.set(id, el);
    }
    // Backwards: children before parents.
    for (let i = elements.length - 1; i >= 0; i--) {
      const el = elements[i]!;
      el.hasText = el.ownText || el.children.some((c) => c.hasText);
    }
    const namesItself = ({ attribs }: Seen): boolean =>
      filled(attribs['aria-label']) || filled(attribs['title']) ||
      (attribs['aria-labelledby'] ?? '').split(/\s+/).some((id) => {
        const target = ids.get(id);
        return target !== undefined && (target.hasText || filled(target.attribs['aria-label']));
      });
    /** Whether a child whose content is `named` or not gives its parent a name. */
    const gives = (child: Seen, named: boolean): boolean => !NAMELESS_TAGS.has(child.tag) && child.attribs['aria-hidden'] !== 'true' &&
      (named || filled(child.attribs['alt']) || namesItself(child));
    for (let i = elements.length - 1; i >= 0; i--) {
      const el = elements[i]!;
      el.named = el.ownText || el.children.some((c) => gives(c, c.named));
      el.namedOutsideFields = el.ownText ||
        el.children.some((c) => c.tag !== 'select' && c.tag !== 'textarea' && c.tag !== 'input' && gives(c, c.namedOutsideFields));
    }
    /** Ids that a label with a name points to. */
    const labelled = new Set<string>();
    for (const el of elements) if (el.tag === 'label' && el.attribs['for'] !== undefined && el.named) labelled.add(el.attribs['for']);
    const fieldNamed = (el: Seen) => namesItself(el) || labelled.has(el.attribs['id'] ?? '') || el.label?.namedOutsideFields === true;

    if (!filled($('html').attr('lang'))) report('html-has-lang');
    for (const el of elements) {
      if (el.hidden) continue;
      const { tag, attribs } = el;
      if (tag === 'a') {
        const isLink = attribs['href'] !== undefined && (attribs['role'] === undefined || attribs['role'] === 'link');
        if (isLink && !namesItself(el) && !el.named) report('link-name', el);
      } else if (tag === 'button') {
        if (!namesItself(el) && !el.named) report('button-name', el);
      } else if (tag === 'select') {
        if (!fieldNamed(el)) report('select-name', el);
      } else if (tag === 'textarea' || (tag === 'input' && !NOT_TEXT_FIELDS.has((attribs['type'] ?? '').trim().toLowerCase()))) {
        if (!filled(attribs['placeholder']) && !fieldNamed(el)) report('label', el);
      }
    }
    return { accessibility: { engine: 'html', violations: STATIC_RULES.flatMap((rule) => found.get(rule) ?? []) } };
  },
};
