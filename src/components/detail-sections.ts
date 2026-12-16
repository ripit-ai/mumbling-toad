/**
 * Pure helpers for the page detail view's sections: which section Tab moves to, and how a link row renders.
 */
import type { LinkRow } from '../storage/links.js';
import { sanitizeForTerminal } from '../utils.js';

export type DetailSection = 'fields' | 'inlinks' | 'outlinks';

const SECTIONS: readonly DetailSection[] = ['fields', 'inlinks', 'outlinks'];

/** Rows read per page of the inlinks/outlinks lists. */
export const LINK_PAGE_SIZE = 20;

/** The section after (`1`) or before (`-1`) `current`, wrapping around. */
export function nextDetailSection(current: DetailSection, dir: 1 | -1): DetailSection {
  const i = SECTIONS.indexOf(current);
  return SECTIONS[(i + dir + SECTIONS.length) % SECTIONS.length]!;
}

export interface LinkCells {
  url: string;
  anchor: string;
  rel: string;
  /** Outlinks only: `int` or `ext`. */
  scope?: 'int' | 'ext';
}

/**
 * The cells of a link row: the other end's URL (source for inlinks, target for outlinks), anchor and rel,
 * sanitized (anchors, rel and URLs come from crawled pages and can carry ESC/OSC sequences). A redirect,
 * meta-refresh or canonical edge without anchor text shows its type in parentheses.
 */
export function formatLinkCells(row: LinkRow, section: 'inlinks' | 'outlinks'): LinkCells {
  const anchor = row.anchor || (row.type === 'hyperlink' ? '' : `(${row.type})`);
  const cells: LinkCells = {
    url: sanitizeForTerminal(section === 'inlinks' ? row.fromUrl : row.toUrl),
    anchor: sanitizeForTerminal(anchor),
    rel: sanitizeForTerminal(row.rel),
  };
  if (section === 'outlinks') cells.scope = row.isInternal ? 'int' : 'ext';
  return cells;
}
