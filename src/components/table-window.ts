/**
 * Pure helpers for the results table: which window of rows to read, and how cells render.
 */
import type { PageData } from '../crawler/types.js';
import { formatSize, sanitizeForTerminal } from '../utils.js';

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

/** Cut `str` to `max` columns, ending in `…` when cut. */
export function truncateCell(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, Math.max(0, max - 1)) + '…';
}

/**
 * Text of a free-text cell (url shows its path; other columns their value, null as empty), sanitized (crawled pages
 * can carry ESC/OSC sequences, e.g. a title with `&#27;`) and truncated to `width`.
 */
export function formatCellText(page: PageData, colKey: string, width: number): string {
  if (colKey === 'inSitemap') {
    const n = page.inSitemap;
    return truncateCell(n === 0 ? 'No' : n === 1 ? 'Yes' : `Yes (${n})`, width);
  }
  if (colKey === 'htmlBytes') return truncateCell(formatSize(page.htmlBytes), width);
  let text = String(page[colKey as keyof PageData] ?? '');
  if (colKey === 'url') {
    try {
      const parsed = new URL(text);
      text = parsed.pathname + parsed.search + parsed.hash;
    } catch {
      // Not a URL: show it as stored.
    }
  }
  return truncateCell(sanitizeForTerminal(text), width);
}
