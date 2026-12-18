/**
 * Pure helpers for the page detail view: which section Tab moves to, how a link row renders, and how the
 * view fits the terminal height (link paging, the fields window, collapsed redirect chains).
 */
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import type { IssueType } from '../analysis/issues/types.js';
import type { LinkRow } from '../storage/links.js';
import { sanitizeForTerminal } from '../utils.js';

export type DetailSection = 'fields' | 'issues' | 'inlinks' | 'outlinks';

/** The sections in Tab order (Ruling 15). */
export const SECTIONS: readonly DetailSection[] = ['fields', 'issues', 'inlinks', 'outlinks'];

/**
 * Terminal rows the page detail view uses around its content: border and padding (4), title and tabs with
 * their margins (4), the status line with its margin (2, always reserved) and the help box (4).
 */
export const DETAIL_CHROME_ROWS = 14;
/** The smallest list or fields window, however short the terminal. */
const MIN_VIEW_ROWS = 3;

/** Link rows per page of the inlinks/outlinks lists: what fits below the list header and above its footer. */
export function linkPageSize(termRows: number): number {
  return Math.max(MIN_VIEW_ROWS, termRows - DETAIL_CHROME_ROWS - 2);
}

/** Field rows shown at once: what fits above the fields' scroll footer. */
export function fieldViewHeight(termRows: number): number {
  return Math.max(MIN_VIEW_ROWS, termRows - DETAIL_CHROME_ROWS - 1);
}

/** The page (`offset`) and the row within it (`selected`) for absolute row `cursor`, clamped to the list. */
export function listPosition(cursor: number, total: number, pageSize: number): { offset: number; selected: number } {
  if (total <= 0) return { offset: 0, selected: 0 };
  const c = Math.max(0, Math.min(cursor, total - 1));
  const offset = Math.floor(c / pageSize) * pageSize;
  return { offset, selected: c - offset };
}

/** The list footer, e.g. `21–28 of 50`. A page that came back empty shows no stale range. */
export function linkFooter(offset: number, rowCount: number, total: number): string {
  if (total <= 0) return '';
  if (rowCount === 0) return `0 of ${total}`;
  return `${offset + 1}–${offset + rowCount} of ${total}`;
}

/** The fields shown, `start` (inclusive) to `end` (exclusive): `height` of them from `scroll`, clamped. */
export function fieldWindow(scroll: number, count: number, height: number): { start: number; end: number } {
  const start = Math.max(0, Math.min(scroll, count - height));
  return { start, end: Math.min(count, start + height) };
}

/** The fields' (or issues') scroll footer; empty when every line is shown. */
export function fieldScrollFooter(start: number, end: number, count: number, noun = 'fields'): string {
  if (end - start >= count) return '';
  return `${start + 1}–${end} of ${count} ${noun} (↑/↓ to scroll)`;
}

/** Numbered lines of a redirect chain's URLs; a chain of more than 3 shows its first and final URL only. */
export function chainHopLines(hopUrls: readonly string[]): string[] {
  if (hopUrls.length <= 3) return hopUrls.map((url, i) => `${i + 1}. ${url}`);
  const last = hopUrls.length;
  return [`1. ${hopUrls[0]}`, `… ${last - 2} more …`, `${last}. ${hopUrls[last - 1]}`];
}

/** The section after (`1`) or before (`-1`) `current`, wrapping around. */
export function nextDetailSection(current: DetailSection, dir: 1 | -1): DetailSection {
  const i = SECTIONS.indexOf(current);
  return SECTIONS[(i + dir + SECTIONS.length) % SECTIONS.length]!;
}

export interface LinkCells {
  url: string;
  /** The edge type: hyperlink, canonical, redirect or meta-refresh. */
  type: string;
  anchor: string;
  rel: string;
  /** Outlinks only: `int` or `ext`. */
  scope?: 'int' | 'ext';
  /** Inlinks only: the source page's HTTP status, `—` when it has none. */
  status?: string;
}

/**
 * The cells of a link row: the other end's URL (source for inlinks, target for outlinks), edge type, anchor
 * and rel, sanitized (anchors, rel and URLs come from crawled pages and can carry ESC/OSC sequences). The
 * lists show every edge type; the Inlinks field counts hyperlinks only, so the type is always shown.
 */
export function formatLinkCells(row: LinkRow, section: 'inlinks' | 'outlinks'): LinkCells {
  const cells: LinkCells = {
    url: sanitizeForTerminal(section === 'inlinks' ? row.fromUrl : row.toUrl),
    type: sanitizeForTerminal(row.type),
    anchor: sanitizeForTerminal(row.anchor),
    rel: sanitizeForTerminal(row.rel),
  };
  if (section === 'outlinks') cells.scope = row.isInternal ? 'int' : 'ext';
  else cells.status = row.fromStatus === null ? '—' : String(row.fromStatus);
  return cells;
}

const ISSUE_TYPE_COLORS: Record<IssueType, string> = { issue: 'red', warning: 'yellow', opportunity: 'cyan', info: 'gray' };

/**
 * A page's issues as field lines: the issue title (an id missing from the registry shows as itself) and its
 * detail, colored by issue type. Sanitized: details hold crawled values such as URLs.
 */
export function issueLines(rows: { issueId: string; detail: string | null }[]): { label: string; value: string; color?: string }[] {
  return rows.map(({ issueId, detail }) => {
    const def = ISSUE_BY_ID.get(issueId);
    const line: { label: string; value: string; color?: string } = {
      label: sanitizeForTerminal(def?.title ?? issueId),
      value: sanitizeForTerminal(detail ?? ''),
    };
    if (def) line.color = ISSUE_TYPE_COLORS[def.type];
    return line;
  });
}
