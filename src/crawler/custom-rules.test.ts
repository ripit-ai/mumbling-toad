import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import { compileRules, parseExtractionRule, parseSearchRule, ruleNames } from './custom-rules.js';

describe('parseSearchRule', () => {
    it('parses plain text as a case-insensitive literal', () => {
        const r = parseSearchRule('GTM: contains googletagmanager.com/gtm.js?id=');
        expect(r).toMatchObject({ name: 'GTM', negate: false });
        if (typeof r === 'string') throw new Error(r);
        expect(r.regex.flags).toBe('gi');
        expect('x GOOGLETAGMANAGER.COM/GTM.JS?ID= y'.match(r.regex)).toHaveLength(1);
        expect('googletagmanagerXcom/gtm.js?id='.match(r.regex)).toBeNull();
    });

    it('parses a regex with flags, and !contains', () => {
        const r = parseSearchRule('No GA: !contains /gtag\\(.config/s');
        if (typeof r === 'string') throw new Error(r);
        expect(r).toMatchObject({ name: 'No GA', negate: true });
        expect(r.regex.source).toBe('gtag\\(.config');
        expect(r.regex.flags).toBe('gs');
    });

    it.each([
        ['contains x', 'Start with a name'],
        [': contains x', 'Start with a name'],
        ['Bad*name: contains x', 'Name may only have letters, digits, spaces, - and _'],
        [`${'n'.repeat(31)}: contains x`, 'Name is longer than 30 characters'],
        ['N: has x', 'Use contains or !contains'],
        ['N: contains', 'Nothing to search for'],
        ['N: contains /(/', 'Invalid regex'],
        ['N: contains /x/g', 'Flags may only be m and s (write [Aa] for either case)'],
        ['N: contains /x/i', 'Flags may only be m and s (write [Aa] for either case)'],
        ['N: contains /x/u', 'Flags may only be m and s (write [Aa] for either case)'],
    ])('%j → %s', (line, error) => {
        expect(parseSearchRule(line)).toEqual(expect.stringContaining(error));
    });
});

describe('parseExtractionRule', () => {
    it.each([
        ['Price: text .price', { name: 'Price', kind: 'text', selector: '.price' }],
        ['Body: html main article', { name: 'Body', kind: 'html', selector: 'main article' }],
        ['OG image: attr meta[property="og:image"] @content', { name: 'OG image', kind: 'attr', selector: 'meta[property="og:image"]', attribute: 'content' }],
        ['Links: count a[href]', { name: 'Links', kind: 'count', selector: 'a[href]' }],
    ])('%j', (line, expected) => {
        expect(parseExtractionRule(line)).toEqual(expected);
    });

    it('parses a regex rule', () => {
        const r = parseExtractionRule('SKU: regex /"sku":"([^"]+)"/s');
        if (typeof r === 'string') throw new Error(r);
        expect(r).toMatchObject({ name: 'SKU', kind: 'regex' });
        expect(r.regex!.flags).toBe('gs');
    });

    it.each([
        ['Price: grab .price', 'Use text, html, attr, count or regex'],
        ['Price: text', 'Missing CSS selector'],
        ['Price: text div[', 'Invalid CSS selector'],
        ['Img: attr img', 'attr needs @attribute'],
        ['Img: attr img @', 'attr needs @attribute'],
        ['SKU: regex sku', 'Write the regex as /pattern/flags'],
        ['SKU: regex /[/', 'Invalid regex'],
    ])('%j → %s', (line, error) => {
        expect(parseExtractionRule(line)).toEqual(expect.stringContaining(error));
    });
});

describe('compileRules', () => {
    it('compiles both lists, searches first in ruleNames', () => {
        const o = { ...DEFAULT_CRAWL_OPTIONS, customSearch: ['GTM: contains gtm.js'], customExtraction: ['Price: text .price'] };
        const rules = compileRules(o);
        expect(rules.search.map((r) => r.name)).toEqual(['GTM']);
        expect(rules.extraction.map((r) => r.name)).toEqual(['Price']);
        expect(ruleNames(o)).toEqual(['GTM', 'Price']);
    });

    it('refuses duplicate names across lists, ignoring case', () => {
        const o = { ...DEFAULT_CRAWL_OPTIONS, customSearch: ['Price: contains x'], customExtraction: ['price: text .p'] };
        expect(() => compileRules(o)).toThrow('Two custom rules are named "price"');
    });

    it('defaults to no rules', () => {
        expect(compileRules(DEFAULT_CRAWL_OPTIONS)).toEqual({ search: [], extraction: [] });
    });
});

describe('regexes that could backtrack without limit', () => {
    it.each(['Dup: contains /(a)\\1/', 'Named: contains /(?<x>a)\\k<x>/', 'Ahead: contains /a(?=b)/', 'Not: contains /a(?!b)/', 'Behind: contains /(?<=a)b/', 'NotBehind: contains /(?<!a)b/'])(
        'refuses %s', (line) => {
            expect(parseSearchRule(line)).toBe("Backreferences and lookarounds aren't supported");
        });

    it('refuses them in regex extraction too, and allows escaped look-alikes', () => {
        expect(parseExtractionRule('X: regex /(a)\\1/')).toBe("Backreferences and lookarounds aren't supported");
        expect(parseSearchRule('Lit: contains /\\\\1 \\(?=x\\)/')).toMatchObject({ name: 'Lit' });
        expect(parseSearchRule('Plain: contains (?=x)')).toMatchObject({ name: 'Plain' });
    });
});
