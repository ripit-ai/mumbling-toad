import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { runCustomRules } from './custom-extract.js';
import { compileRules } from './custom-rules.js';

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
