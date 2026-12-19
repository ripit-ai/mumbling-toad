import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tmpDir } from '../storage/test-helpers.js';
import { resolveHeadless } from './flags.js';

describe('resolveHeadless', () => {
    it('is off on a terminal without --headless, and needs no headless flags then', () => {
        expect(resolveHeadless({}, true, true)).toEqual({ headless: false, exports: [], outputDir: process.cwd(), failOn: null, maxPages: null, compareWith: null, failOnNew: null });
    });

    it('turns on with --headless, or when stdout is not a terminal and there is work to do', () => {
        expect(resolveHeadless({ headless: true }, true, true).headless).toBe(true);
        expect(resolveHeadless({}, false, true).headless).toBe(true);
        expect(resolveHeadless({}, false, false).headless).toBe(false);
    });

    it('reads exports, the output directory and --fail-on', () => {
        const dir = tmpDir();
        expect(resolveHeadless({ headless: true, export: 'pages, issues-summary', outputDir: dir, failOn: 'medium', maxPages: '50' }, true, true))
            .toEqual({ headless: true, exports: ['pages', 'issues-summary'], outputDir: dir, failOn: 'medium', maxPages: 50, compareWith: null, failOnNew: null });
    });

    it.each([
        [{ headless: true, export: 'pages,bogus' }, /unknown export "bogus"/],
        [{ headless: true, failOn: 'urgent' }, /--fail-on expects high, medium or low/],
        [{ headless: true, outputDir: '/nope/out' }, /--output-dir \/nope\/out does not exist/],
        [{ export: 'pages' }, /--export needs --headless/],
        [{ failOn: 'high' }, /--fail-on needs --headless/],
        [{ config: 'x.json' }, /--config needs --headless/],
        [{ maxPages: '10' }, /--max-pages needs --headless/],
        [{ headless: true, maxPages: 'ten' }, /--max-pages expects a whole number of at least 1/],
    ])('refuses %o', (flags, message) => {
        expect(() => resolveHeadless(flags, true, true)).toThrow(message);
    });

    it('accepts an existing output directory given relative to the working directory', () => {
        const dir = tmpDir();
        mkdirSync(join(dir, 'out'));
        expect(resolveHeadless({ headless: true, outputDir: join(dir, 'out') }, true, true).outputDir).toBe(join(dir, 'out'));
    });
});

describe('resolveHeadless: comparing', () => {
    it('parses --compare-with as an id or previous, and --fail-on-new', () => {
        expect(resolveHeadless({ headless: true, compareWith: '12', failOnNew: 'high', export: 'compare' }, true, true))
            .toMatchObject({ compareWith: 12, failOnNew: 'high', exports: ['compare'] });
        expect(resolveHeadless({ headless: true, compareWith: 'previous' }, true, true)).toMatchObject({ compareWith: 'previous', failOnNew: null });
        expect(resolveHeadless({ headless: true }, true, true)).toMatchObject({ compareWith: null, failOnNew: null });
    });

    it.each([
        [{ headless: true, compareWith: 'last' }, '--compare-with expects a session id or "previous"'],
        [{ headless: true, failOnNew: 'high' }, '--fail-on-new needs --compare-with'],
        [{ headless: true, compareWith: 'previous', failOnNew: 'severe' }, '--fail-on-new expects high, medium or low'],
        [{ headless: true, export: 'compare' }, '--export compare needs --compare-with'],
        [{ compareWith: 'previous' }, '--compare-with needs --headless'],
    ])('refuses %j', (flags, message) => {
        expect(() => resolveHeadless(flags, true, true)).toThrow(message);
    });
});
