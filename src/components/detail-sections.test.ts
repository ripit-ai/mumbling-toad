import { describe, expect, it } from 'vitest';
import { formatLinkCells, nextDetailSection } from './detail-sections.js';
import type { LinkRow } from '../storage/links.js';

const row = (over: Partial<LinkRow> = {}): LinkRow => ({
  fromUrl: 'https://e.com/from',
  toUrl: 'https://e.com/to',
  type: 'hyperlink',
  anchor: 'Anchor',
  rel: 'nofollow',
  nofollow: true,
  isInternal: false,
  position: 0,
  ...over,
});

describe('nextDetailSection', () => {
  it('cycles fields → inlinks → outlinks and wraps forwards', () => {
    expect(nextDetailSection('fields', 1)).toBe('inlinks');
    expect(nextDetailSection('inlinks', 1)).toBe('outlinks');
    expect(nextDetailSection('outlinks', 1)).toBe('fields');
  });

  it('wraps backwards', () => {
    expect(nextDetailSection('fields', -1)).toBe('outlinks');
    expect(nextDetailSection('outlinks', -1)).toBe('inlinks');
    expect(nextDetailSection('inlinks', -1)).toBe('fields');
  });
});

describe('formatLinkCells', () => {
  it('shows the source URL for inlinks and the target plus int/ext for outlinks', () => {
    expect(formatLinkCells(row(), 'inlinks')).toEqual({ url: 'https://e.com/from', anchor: 'Anchor', rel: 'nofollow' });
    expect(formatLinkCells(row(), 'outlinks')).toEqual({ url: 'https://e.com/to', anchor: 'Anchor', rel: 'nofollow', scope: 'ext' });
    expect(formatLinkCells(row({ isInternal: true }), 'outlinks').scope).toBe('int');
  });

  it('labels non-hyperlink edges and an empty anchor', () => {
    expect(formatLinkCells(row({ type: 'redirect', anchor: '' }), 'outlinks').anchor).toBe('(redirect)');
    expect(formatLinkCells(row({ type: 'hyperlink', anchor: '' }), 'outlinks').anchor).toBe('');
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
