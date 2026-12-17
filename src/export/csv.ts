import { stringify } from 'csv-stringify/sync';
import fs from 'fs';
import type { PageData } from '../crawler/types.js';
import { absoluteScreenshot } from '../storage/paths.js';

/** Rows per write when streaming an export. */
export const EXPORT_BATCH_SIZE = 5000;

export const CSV_COLUMNS: readonly string[] = [
  'url', 'finalUrl', 'statusCode', 'title',
  'isIndexable', 'indexabilityReasons',
  'metaDescription', 'h1', 'wordCount',
  'responseTimeMs', 'contentType',
  'canonical', 'fetchStatus', 'crawlDepth',
  'redirectUrl', 'redirectType', 'outlinksCount',
  'inlinksCount', 'uniqueInlinksCount', 'screenshot',
];

function toRecord(page: PageData, dbPath: string, sessionId: number): Record<string, unknown> {
  return {
    ...page,
    indexabilityReasons: page.indexabilityReasons.join('; '),
    screenshot: absoluteScreenshot(dbPath, sessionId, page) ?? '',
  };
}

/**
 * Write pages as CSV, consuming the iterable in batches of EXPORT_BATCH_SIZE rows. The database path
 * and session id give each screenshot's absolute path.
 */
export function exportToCsv(pages: Iterable<PageData>, outputPath: string, dbPath: string, sessionId: number): void {
  const columns = [...CSV_COLUMNS];
  const fd = fs.openSync(outputPath, 'w');
  try {
    fs.writeSync(fd, stringify([], { header: true, columns }));
    let batch: Record<string, unknown>[] = [];
    const write = () => {
      if (batch.length === 0) return;
      // Scraped values come from arbitrary sites: neutralize =, +, -, @ (formula injection in Excel/Sheets).
      fs.writeSync(fd, stringify(batch, { columns, escape_formulas: true }));
      batch = [];
    };
    for (const page of pages) {
      batch.push(toRecord(page, dbPath, sessionId));
      if (batch.length >= EXPORT_BATCH_SIZE) write();
    }
    write();
  } finally {
    fs.closeSync(fd);
  }
}
