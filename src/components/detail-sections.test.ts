import { describe, expect, it } from 'vitest';
import {
  chainHopLines, DETAIL_CHROME_ROWS, fieldScrollFooter, fieldViewHeight, fieldWindow, formatLinkCells, issueLines,
  linkFooter, linkPageSize, listPosition, nextDetailSection,
} from './detail-sections.js';
import type { LinkRow } from '../storage/links.js';
import { ISSUES } from '../analysis/issues/registry.js';

const row = (over: Partial<LinkRow> = {}): LinkRow => ({
  fromUrl: 'https://e.com/from',
  toUrl: 'https://e.com/to',
  type: 'hyperlink',
  anchor: 'Anchor',
  rel: 'nofollow',
  nofollow: true,
  isInternal: false,
  position: 0,
  fromStatus: null,
  ...over,
});

describe('nextDetailSection', () => {
  it('cycles fields → issues → inlinks → outlinks and wraps forwards', () => {
    expect(nextDetailSection('fields', 1)).toBe('issues');
    expect(nextDetailSection('issues', 1)).toBe('inlinks');
    expect(nextDetailSection('inlinks', 1)).toBe('outlinks');
    expect(nextDetailSection('outlinks', 1)).toBe('fields');
  });

  it('wraps backwards', () => {
    expect(nextDetailSection('fields', -1)).toBe('outlinks');
    expect(nextDetailSection('outlinks', -1)).toBe('inlinks');
    expect(nextDetailSection('inlinks', -1)).toBe('issues');
    expect(nextDetailSection('issues', -1)).toBe('fields');
  });
});

describe('formatLinkCells', () => {
  it('shows the source URL for inlinks and the target plus int/ext for outlinks', () => {
    expect(formatLinkCells(row(), 'inlinks')).toEqual({ url: 'https://e.com/from', type: 'hyperlink', anchor: 'Anchor', rel: 'nofollow', status: '—' });
    expect(formatLinkCells(row(), 'outlinks')).toEqual({ url: 'https://e.com/to', type: 'hyperlink', anchor: 'Anchor', rel: 'nofollow', scope: 'ext' });
    expect(formatLinkCells(row({ isInternal: true }), 'outlinks').scope).toBe('int');
  });

  it('shows the source page status for inlinks only', () => {
    expect(formatLinkCells(row({ fromStatus: 404 }), 'inlinks').status).toBe('404');
    expect(formatLinkCells(row({ fromStatus: 404 }), 'outlinks').status).toBeUndefined();
  });

  it('has a Type cell for every edge type, in both lists (C4: the Inlinks count is hyperlinks only)', () => {
    for (const type of ['hyperlink', 'canonical', 'redirect', 'meta-refresh'] as const) {
      expect(formatLinkCells(row({ type, anchor: '' }), 'inlinks').type).toBe(type);
      expect(formatLinkCells(row({ type, anchor: '' }), 'outlinks').type).toBe(type);
    }
    expect(formatLinkCells(row({ type: 'redirect', anchor: '' }), 'outlinks').anchor).toBe('');
  });

  it('sanitizes terminal control sequences from crawled values', () => {
    const cells = formatLinkCells(row({ toUrl: 'https://e.com/\u001b]8;;x', anchor: 'a\u001b[31mred', rel: '\u009bx' }), 'outlinks');
    const controls = [...cells.url, ...cells.anchor, ...cells.rel].filter((c) => {
      const code = c.charCodeAt(0);
      return code < 0x20 || (code >= 0x7f && code <= 0x9f);
    });
    expect(controls).toEqual([]);
    expect(cells.anchor).toBe('a\ufffd[31mred');
  });
});

describe('issueLines', () => {
  it('labels by issue title, colors by type, and keeps unknown ids uncolored', () => {
    expect(issueLines([{ issueId: 'response-4xx', detail: '404' }, { issueId: 'gone', detail: null }])).toEqual([
      { label: '4xx client error', value: '404', color: 'red' },
      { label: 'gone', value: '' },
    ]);
  });

  it('colors warnings yellow, opportunities cyan and info gray', () => {
    const idOf = (type: string) => ISSUES.find((d) => d.type === type)!.id;
    const lines = issueLines(['warning', 'opportunity', 'info'].map((t) => ({ issueId: idOf(t), detail: null })));
    expect(lines.map((l) => l.color)).toEqual(['yellow', 'cyan', 'gray']);
  });

  it('sanitizes crawled details', () => {
    const [line] = issueLines([{ issueId: 'response-4xx', detail: 'https://e.com/\u001b]8;;x' }]);
    expect(line!.value).toBe('https://e.com/\ufffd]8;;x');
  });
});

describe('page detail sizing (I3)', () => {
  it('fits the link list to the terminal height, never below 3 rows', () => {
    expect(linkPageSize(24)).toBe(24 - DETAIL_CHROME_ROWS - 2);
    expect(linkPageSize(50)).toBe(50 - DETAIL_CHROME_ROWS - 2);
    expect(linkPageSize(10)).toBe(3);
    expect(fieldViewHeight(24)).toBe(24 - DETAIL_CHROME_ROWS - 1);
    expect(fieldViewHeight(5)).toBe(3);
  });
});

describe('listPosition', () => {
  it('maps an absolute cursor to a page offset and the row within it', () => {
    expect(listPosition(0, 50, 8)).toEqual({ offset: 0, selected: 0 });
    expect(listPosition(9, 50, 8)).toEqual({ offset: 8, selected: 1 });
  });
  it('clamps to the list', () => {
    expect(listPosition(-3, 50, 8)).toEqual({ offset: 0, selected: 0 });
    expect(listPosition(99, 50, 8)).toEqual({ offset: 48, selected: 1 });
    expect(listPosition(5, 0, 8)).toEqual({ offset: 0, selected: 0 });
  });
  it('re-pages the same row when the page size changes (terminal resize)', () => {
    expect(listPosition(25, 50, 20)).toEqual({ offset: 20, selected: 5 });
    expect(listPosition(25, 50, 8)).toEqual({ offset: 24, selected: 1 });
  });
});

describe('linkFooter', () => {
  it('shows the visible range', () => {
    expect(linkFooter(20, 8, 50)).toBe('21–28 of 50');
  });
  it('never shows a stale range when the page came back empty', () => {
    expect(linkFooter(20, 0, 50)).toBe('0 of 50');
    expect(linkFooter(0, 0, 0)).toBe('');
  });
});

describe('fieldWindow', () => {
  it('shows every field when they fit', () => {
    expect(fieldWindow(0, 5, 9)).toEqual({ start: 0, end: 5 });
    expect(fieldWindow(3, 5, 9)).toEqual({ start: 0, end: 5 });
  });
  it('scrolls a window of `height` fields, clamped to the ends', () => {
    expect(fieldWindow(4, 30, 9)).toEqual({ start: 4, end: 13 });
    expect(fieldWindow(99, 30, 9)).toEqual({ start: 21, end: 30 });
    expect(fieldWindow(-2, 30, 9)).toEqual({ start: 0, end: 9 });
  });
  it('footer only when some fields are hidden', () => {
    expect(fieldScrollFooter(0, 5, 5)).toBe('');
    expect(fieldScrollFooter(4, 13, 30)).toBe('5–13 of 30 fields (↑/↓ to scroll)');
  });
});

describe('chainHopLines', () => {
  it('lists up to 3 hops in full, numbered', () => {
    expect(chainHopLines(['a', 'b', 'c'])).toEqual(['1. a', '2. b', '3. c']);
  });
  it('collapses a long chain to first hop, a count of the hidden ones, and the final hop', () => {
    const urls = Array.from({ length: 101 }, (_, i) => `u${i}`);
    expect(chainHopLines(urls)).toEqual(['1. u0', '… 99 more …', '101. u100']);
  });
});
