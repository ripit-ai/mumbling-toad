import { describe, expect, it } from 'vitest';
import { makePage } from '../test-support/pages.js';
import { formatConsoleMessage } from './console-panel.js';
import { buildFields } from './page-detail.js';
import { buildStatRows } from './sidebar.js';
import { statusMessage } from './status-bar.js';
import { formatCellText } from './table-window.js';

// cheerio decodes `&#27;` into a raw ESC, so a crawled page can carry OSC/CSI sequences.
const EVIL = 'Hi\u001b]0;pwned\u0007\u001b[2J there';
// eslint-disable-next-line no-control-regex -- matches the control characters that must not get through
const ESC_OR_BEL = /[\u0000-\u001f\u007f-\u009f]/;

describe('crawled strings are sanitized before they reach the terminal', () => {
    it('table cells', () => {
        const page = makePage(`https://e.com/${encodeURIComponent('x')}`, {
            title: EVIL,
            h1: EVIL,
            metaDescription: EVIL,
            canonical: EVIL,
            contentType: EVIL,
            redirectUrl: EVIL,
        });
        for (const key of ['title', 'h1', 'metaDescription', 'canonical', 'contentType', 'url', 'redirectUrl']) {
            const text = formatCellText(page, key, 200);
            expect(text).not.toMatch(ESC_OR_BEL);
        }
        expect(formatCellText(page, 'title', 200)).toBe('Hi�]0;pwned��[2J there');
        expect(formatCellText(makePage('not a url \u001b[31m'), 'url', 200)).not.toMatch(ESC_OR_BEL);
        expect(formatCellText(page, 'title', 5)).toBe('Hi�]…');
        // A row without a redirect shows an empty cell, not "null".
        expect(formatCellText(makePage('https://e.com/'), 'redirectUrl', 20)).toBe('');
    });

    it('page detail field values', () => {
        const page = makePage('https://e.com/a', {
            url: `https://e.com/${EVIL}`,
            finalUrl: EVIL,
            title: EVIL,
            h1: EVIL,
            metaDescription: EVIL,
            canonical: EVIL,
            contentType: EVIL,
            errorMessage: EVIL,
            fetchStatus: 'network-error',
            indexabilityReasons: [EVIL],
            redirectUrl: EVIL,
            redirectType: 'meta-refresh',
        });
        const fields = buildFields(page);
        for (const field of fields) {
            expect(field.value, field.label).not.toMatch(ESC_OR_BEL);
        }
        expect(fields.find((f) => f.label === 'Redirect To')?.value).toBe('Hi�]0;pwned��[2J there');
        expect(fields.find((f) => f.label === 'Redirect Type')?.value).toBe('meta-refresh');
    });

    it('page detail shows (none) for a row without a redirect', () => {
        const fields = buildFields(makePage('https://e.com/'));
        expect(fields.find((f) => f.label === 'Redirect To')?.value).toBe('(none)');
        expect(fields.find((f) => f.label === 'Redirect Type')?.value).toBe('(none)');
    });

    it('page detail redirect chain and inlinks', () => {
        const page = makePage('https://e.com/a', { inlinksCount: 3, uniqueInlinksCount: 2 });
        const fields = buildFields(page, {
            startUrl: 'https://e.com/a', finalUrl: EVIL, hops: 2, hopUrls: ['https://e.com/a', `https://e.com/${EVIL}`, EVIL],
            finalStatusCode: 200, isLoop: false, hasTemporary: true,
        });
        for (const field of fields) expect(field.value, field.label).not.toMatch(ESC_OR_BEL);
        expect(fields.find((f) => f.label === 'Inlinks')?.value).toBe('3 (2 unique)');
        const at = fields.findIndex((f) => f.label === 'Redirect Chain');
        expect(fields[at]?.value).toBe('2 hops, final 200, temporary');
        expect(fields.slice(at + 1, at + 4).map((f) => [f.label, f.value])).toEqual([
            ['', '1. https://e.com/a'],
            ['', '2. https://e.com/Hi�]0;pwned��[2J there'],
            ['', '3. Hi�]0;pwned��[2J there'],
        ]);
        const loop = buildFields(page, {
            startUrl: 'https://e.com/a', finalUrl: null, hops: 2, hopUrls: ['https://e.com/a', 'https://e.com/b', 'https://e.com/a'],
            finalStatusCode: null, isLoop: true, hasTemporary: false,
        });
        expect(loop.find((f) => f.label === 'Redirect Chain')?.value).toBe('2 hops, loop');
        expect(buildFields(makePage('https://e.com/')).find((f) => f.label === 'Inlinks')?.value).toBe('(not analyzed)');
        expect(buildFields(makePage('https://e.com/')).find((f) => f.label === 'Redirect Chain')).toBeUndefined();
    });

    it('page detail collapses a long redirect chain to first hop, hidden count and final hop (I3)', () => {
        const hopUrls = Array.from({ length: 101 }, (_, i) => `https://e.com/${i}`);
        const fields = buildFields(makePage('https://e.com/0'), {
            startUrl: hopUrls[0]!, finalUrl: null, hops: 100, hopUrls, finalStatusCode: null, isLoop: false, hasTemporary: false,
        });
        const at = fields.findIndex((f) => f.label === 'Redirect Chain');
        expect(fields.slice(at + 1, at + 4).map((f) => f.value)).toEqual(['1. https://e.com/0', '… 99 more …', '101. https://e.com/100']);
        expect(fields[at + 4]?.label).toBe('Canonical');
    });

    it('console panel messages', () => {
        expect(formatConsoleMessage(`Error crawling ${EVIL}`, 200)).toBe('Error crawling Hi�]0;pwned��[2J there');
        expect(formatConsoleMessage(EVIL, 6)).toBe('Hi�]0…');
    });

    it('status bar error and export messages', () => {
        expect(statusMessage({ errorMessage: `Error: ${EVIL}` })).not.toMatch(ESC_OR_BEL);
        expect(statusMessage({ exportMessage: EVIL })).not.toMatch(ESC_OR_BEL);
        expect(statusMessage({ analysis: { index: 1, total: 2, label: 'Redirect chains', pct: 40 } })).toBe(
            'Analyzing: Redirect chains (1/2) 40%',
        );
        expect(statusMessage({ isPaused: true })).toBe('PAUSED — press p to resume, a to analyze');
    });

    it('sidebar content type labels', () => {
        const rows = buildStatRows({
            pagesCrawled: 1, pagesInQueue: 0, errors: 0, blockedByRobots: 0, startTime: 0, endTime: 0, uniqueUrlsFound: 1,
            indexableCount: 1, nonIndexableCount: 0, statusCodes: {}, contentTypes: { [EVIL]: 1 },
            totalResponseTimeMs: 0, pausedDurationMs: 0,
        }, 0);
        for (const row of rows) {
            expect(row.label ?? '').not.toMatch(ESC_OR_BEL);
            expect(row.value ?? '').not.toMatch(ESC_OR_BEL);
        }
    });
});
