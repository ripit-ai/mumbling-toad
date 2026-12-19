/** Run a session's custom search and extraction rules on one page. */
import { setFlagsFromString } from 'node:v8';
import type { CheerioAPI } from 'cheerio';
import type { CompiledRules, ExtractionRule } from './custom-rules.js';

// A user's regex that backtracks without limit (`(a+)+$` on a long run of a's) would block the event loop, and with
// it the whole crawl, indefinitely. With this flag V8 reruns such a match on its linear-time engine instead. That
// engine has no backreferences or lookarounds, so rule parsing refuses those (custom-rules.ts). The flag applies to
// regexes compiled afterwards, and is process-wide: it only changes how long a pathological match takes.
setFlagsFromString('--enable-experimental-regexp-engine-on-excessive-backtracks');

/** Matches joined into one value, and the value's length cap. */
const MAX_MATCHES = 10;
const MAX_VALUE_CHARS = 1000;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function joinValues(values: Iterable<string>): string {
    const out: string[] = [];
    for (const v of values) {
        const c = collapse(v);
        if (c === '') continue;
        out.push(c);
        if (out.length === MAX_MATCHES) break;
    }
    return out.join(' | ').slice(0, MAX_VALUE_CHARS);
}

function* regexValues(regex: RegExp, html: string): Generator<string> {
    for (const m of html.matchAll(regex)) yield m[1] ?? m[0];
}

function extract(rule: ExtractionRule, $: CheerioAPI, html: string): string {
    if (rule.kind === 'regex') return joinValues(regexValues(rule.regex!, html));
    const matches = $(rule.selector!);
    if (rule.kind === 'count') return String(matches.length);
    const values = matches.toArray().map((el) => {
        if (rule.kind === 'text') return $(el).text();
        if (rule.kind === 'html') return $(el).html() ?? '';
        return $(el).attr(rule.attribute!) ?? '';
    });
    return joinValues(values);
}

/**
 * Every rule's value for the page: a search rule's number of matches in `html` (the HTML the page was parsed
 * from), an extraction rule's ` | `-joined matches (at most 10, at most 1,000 characters). A rule that throws
 * gets "" and is reported to `onRuleError`.
 */
export function runCustomRules(
    rules: CompiledRules,
    $: CheerioAPI,
    html: string,
    onRuleError: (name: string, err: unknown) => void,
): Record<string, string | number> {
    const values: Record<string, string | number> = {};
    for (const rule of rules.search) {
        try {
            const matches = html.matchAll(rule.regex);
            let count = 0;
            while (!matches.next().done) count++;
            values[rule.name] = count;
        } catch (err) {
            values[rule.name] = '';
            onRuleError(rule.name, err);
        }
    }
    for (const rule of rules.extraction) {
        try {
            values[rule.name] = extract(rule, $, html);
        } catch (err) {
            values[rule.name] = '';
            onRuleError(rule.name, err);
        }
    }
    return values;
}
