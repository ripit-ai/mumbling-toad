/**
 * Custom search and extraction rules: one line of text each, stored in the crawl options (customSearch,
 * customExtraction) and parsed here for the Options screen, --config and the engine.
 *
 *   <Name>: contains <text | /regex/flags>      <Name>: !contains <text | /regex/flags>
 *   <Name>: text <css>   html <css>   attr <css> @<attribute>   count <css>   regex /regex/flags
 */
import { load } from 'cheerio/slim';
import type { CrawlOptions } from './types.js';

export const MAX_RULES = 20;
const MAX_NAME = 30;

export interface SearchRule {
    name: string;
    /** `!contains`: the rule hits when there is no match. */
    negate: boolean;
    /** Always global. */
    regex: RegExp;
}

export type ExtractionKind = 'text' | 'html' | 'attr' | 'count' | 'regex';

export interface ExtractionRule {
    name: string;
    kind: ExtractionKind;
    selector?: string;
    attribute?: string;
    /** `regex` rules; always global. */
    regex?: RegExp;
}

export interface CompiledRules {
    search: SearchRule[];
    extraction: ExtractionRule[];
}

/** The rule's name and the rest of the line, or an error. */
function splitName(line: string): { name: string; rest: string } | string {
    const colon = line.indexOf(':');
    const name = colon < 0 ? '' : line.slice(0, colon).trim();
    if (name === '') return 'Start with a name, then a colon (Price: text .price)';
    if (name.length > MAX_NAME) return `Name is longer than ${MAX_NAME} characters`;
    if (!/^[A-Za-z0-9 _-]+$/.test(name)) return 'Name may only have letters, digits, spaces, - and _';
    return { name, rest: line.slice(colon + 1).trim() };
}

/**
 * True when a pattern has a backreference (`\1`, `\k<name>`) or a lookaround (`(?=`, `(?!`, `(?<=`, `(?<!`):
 * the constructs V8's linear-time fallback engine can't run, so a catastrophic pattern using them would hang the
 * crawl (see custom-extract.ts). Escaped characters are skipped.
 */
function needsBacktracking(source: string): boolean {
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === '\\') {
            const next = source[i + 1] ?? '';
            if (/[1-9k]/.test(next)) return true;
            i++;
        } else if (c === '(' && /^\?(?:=|!|<=|<!)/.test(source.slice(i + 1, i + 4))) {
            return true;
        }
    }
    return false;
}

/** `/source/flags` as a global RegExp, or an error; null when `text` is not written as a regex. */
function regexLiteral(text: string): RegExp | string | null {
    const last = text.lastIndexOf('/');
    if (!text.startsWith('/') || last < 1) return null;
    const flags = text.slice(last + 1);
    // No i or u: V8's linear-time fallback engine can't run them (see custom-extract.ts). Write [Aa] for either case.
    if (!/^[ms]*$/.test(flags)) return 'Flags may only be m and s (write [Aa] for either case)';
    if (needsBacktracking(text.slice(1, last))) return "Backreferences and lookarounds aren't supported";
    try {
        return new RegExp(text.slice(1, last), `g${flags}`);
    } catch (err) {
        return `Invalid regex: ${err instanceof Error ? err.message : String(err)}`;
    }
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The first word and the rest. */
function splitWord(text: string): [string, string] {
    const m = /^(\S+)\s*([\s\S]*)$/.exec(text);
    return m ? [m[1]!, m[2]!.trim()] : ['', ''];
}

export function parseSearchRule(line: string): SearchRule | string {
    const named = splitName(line);
    if (typeof named === 'string') return named;
    const [op, target] = splitWord(named.rest);
    if (op !== 'contains' && op !== '!contains') return 'Use contains or !contains after the name';
    if (target === '') return 'Nothing to search for';
    const literal = regexLiteral(target);
    if (typeof literal === 'string') return literal;
    return { name: named.name, negate: op === '!contains', regex: literal ?? new RegExp(escapeRegex(target), 'gi') };
}

function cssError(selector: string): string | null {
    if (selector === '') return 'Missing CSS selector';
    try {
        load('')(selector);
        return null;
    } catch (err) {
        return `Invalid CSS selector: ${err instanceof Error ? err.message : String(err)}`;
    }
}

export function parseExtractionRule(line: string): ExtractionRule | string {
    const named = splitName(line);
    if (typeof named === 'string') return named;
    const { name } = named;
    const [kind, expr] = splitWord(named.rest);
    switch (kind) {
        case 'text':
        case 'html':
        case 'count': {
            const error = cssError(expr);
            return error ?? { name, kind, selector: expr };
        }
        case 'attr': {
            const at = expr.lastIndexOf('@');
            const attribute = at < 0 ? '' : expr.slice(at + 1).trim();
            if (attribute === '' || /\s/.test(attribute)) return 'attr needs @attribute after the selector (img @src)';
            const selector = expr.slice(0, at).trim();
            const error = cssError(selector);
            return error ?? { name, kind, selector, attribute };
        }
        case 'regex': {
            const regex = regexLiteral(expr);
            if (regex === null) return 'Write the regex as /pattern/flags';
            return typeof regex === 'string' ? regex : { name, kind, regex };
        }
        default:
            return 'Use text, html, attr, count or regex after the name';
    }
}

/** An error when a name is used twice (case ignored) in `names`, else null. */
export function duplicateNameError(names: readonly string[]): string | null {
    const seen = new Set<string>();
    for (const n of names) {
        const key = n.toLowerCase();
        if (seen.has(key)) return `Two custom rules are named "${n}"`;
        seen.add(key);
    }
    return null;
}

/** Both lists parsed; throws on an invalid line or a duplicate name (options are validated before they're saved). */
export function compileRules(options: Pick<CrawlOptions, 'customSearch' | 'customExtraction'>): CompiledRules {
    const parse = <T>(lines: readonly string[], parser: (l: string) => T | string, label: string): T[] =>
        lines.map((line, i) => {
            const r = parser(line);
            if (typeof r === 'string') throw new Error(`${label} rule ${i + 1}: ${r}`);
            return r;
        });
    const search = parse(options.customSearch ?? [], parseSearchRule, 'Custom search');
    const extraction = parse(options.customExtraction ?? [], parseExtractionRule, 'Custom extraction');
    const dup = duplicateNameError([...search, ...extraction].map((r) => r.name));
    if (dup) throw new Error(dup);
    return { search, extraction };
}

/** The rule names, searches first: the Custom view's and export's columns. */
export function ruleNames(options: Pick<CrawlOptions, 'customSearch' | 'customExtraction'>): string[] {
    const { search, extraction } = compileRules(options);
    return [...search.map((r) => r.name), ...extraction.map((r) => r.name)];
}
