import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { runCustomRules } from './custom-extract.js';
import { compileRules } from './custom-rules.js';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';

describe('runCustomRules', () => {
    it('records "" for a rule that throws and reports it, without stopping the other rules', () => {
        const rules = compileRules({ customSearch: ['Boom: contains /x/'], customExtraction: ['Title: text title'] });
        const boom = rules.search[0]!.regex;
        boom[Symbol.matchAll] = () => {
            throw new Error('too deep');
        };
        const onError = vi.fn();
        const html = '<html><head><title>Hi</title></head><body>x</body></html>';
        expect(runCustomRules(rules, load(html), html, onError)).toEqual({ Boom: '', Title: 'Hi' });
        expect(onError).toHaveBeenCalledWith('Boom', expect.any(Error));
    });
});

describe('catastrophic regexes', () => {
    it.each(['', 'm', 's', 'ms'])('finish quickly with flags "%s"', (flags) => {
        const rules = compileRules({ ...DEFAULT_CRAWL_OPTIONS, customSearch: [`Bad: contains /(a+)+$/${flags}`, `Worse: contains /(a|aa)*c/${flags}`], customExtraction: [] });
        // 30 characters take the backtracking engine seconds per pattern; the fallback engine, none.
        const html = `<html><body>${'a'.repeat(30)}b</body></html>`;
        const started = Date.now();
        const values = runCustomRules(rules, load(html), html, () => {});
        expect(Date.now() - started).toBeLessThan(2000);
        expect(values).toEqual({ Bad: 0, Worse: 0 });
    });
});
