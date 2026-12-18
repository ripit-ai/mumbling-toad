/** Pure helpers for the Images view: how an image row and the footer under the table read. */
import type { ImageRow } from '../storage/images.js';
import { sanitizeForTerminal } from '../utils.js';

/** A declared size, in B under 1 KB, else KB (one decimal under 10), else MB; '' when none was declared. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}

/** The status cell: the HTTP status, or why there is none. */
function statusText(row: ImageRow): string {
  if (row.statusCode !== null) return String(row.statusCode);
  if (row.fetchStatus === null) return 'Not fetched';
  if (row.fetchStatus === 'blocked-robots') return 'Blocked';
  return 'No response';
}

/** The cells of an image row (crawled text sanitized). */
export function formatImageCells(row: ImageRow): { url: string; status: string; type: string; size: string; pages: string; noAlt: string } {
  return {
    url: sanitizeForTerminal(row.url),
    status: statusText(row),
    type: sanitizeForTerminal(row.contentType.split(';')[0]!.trim()),
    size: formatSize(row.sizeBytes),
    pages: String(row.pages),
    noAlt: String(row.noAlt),
  };
}

/** The two footer lines under the table: the selected image's full URL, then its alt text (and redirect). */
export function imageFooter(row: ImageRow | undefined): [string, string] {
  if (!row) return ['', ''];
  const parts = [
    row.alt !== null ? `Alt: ${row.alt}` : row.pages === 0 ? 'Not shown with <img> on any crawled page (linked)' : 'No alt text',
  ];
  if (row.redirectUrl) parts.push(`Redirects to ${row.redirectUrl}`);
  return [sanitizeForTerminal(row.url), sanitizeForTerminal(parts.join('  ·  '))];
}
