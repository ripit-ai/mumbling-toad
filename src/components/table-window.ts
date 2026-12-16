/**
 * Pure helpers for the results table: which window of rows to read, and how cells render.
 */
import type { PageData } from '../crawler/types.js';

/** The rows to read for a scroll position: clamped so the window never runs past the data. */
export function windowRange(total: number, scrollOffset: number, visibleRows: number): { offset: number; limit: number } {
  const rows = Math.max(0, visibleRows);
  const offset = Math.max(0, Math.min(scrollOffset, total - rows));
  return { offset, limit: Math.max(0, Math.min(rows, total - offset)) };
}

/** Status column text: the code, `blocked` for robots-blocked rows, `—` for other rows without a response. */
export function formatStatusCell(page: PageData): string {
  if (page.statusCode !== null) return String(page.statusCode);
  return page.fetchStatus === 'blocked-robots' ? 'blocked' : '—';
}

/** Depth column text: `—` for an unknown depth (-1). */
export function formatDepthCell(page: PageData): string {
  return page.crawlDepth === -1 ? '—' : String(page.crawlDepth);
}
