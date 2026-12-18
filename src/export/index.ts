import fs from 'fs';
import { iterateChains } from '../analysis/redirect-chains.js';
import { exportToCsv, CSV_COLUMNS, EXPORT_BATCH_SIZE } from './csv.js';
import { exportToJson } from './json.js';
import { renderIssuesMarkdown, writeBrokenLinksCsv, writeImagesCsv, writeIssuesCsv, writeRedirectsCsv } from './reports.js';
import { rebuildStats } from '../storage/stats.js';
import type { PageQuery } from '../storage/page-query.js';
import type { Store } from '../storage/store.js';

export { CSV_COLUMNS };

/** The name every export file starts with: the sanitized domain and a YYYYMMDD-HHmmss (UTC) timestamp. */
export function exportBaseName(domain: string, now: Date = new Date()): string {
  // Sanitize domain: remove protocol, replace special chars
  const sanitized = domain
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]/gi, '-')
    .toLowerCase();

  // Generate timestamp: YYYYMMDD-HHmmss
  const timestamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15);

  return `${sanitized}-${timestamp}`;
}

/** The session, after flushing the write buffer (rows still in it belong in the export). Throws when absent. */
function flushedSession(store: Store, sessionId: number) {
  const session = store.sessions.get(sessionId);
  if (!session) throw new Error(`Session ${sessionId} not found`);
  store.buffer.flush();
  return session;
}

/**
 * Export the session's pages matching `query`, in its order, to CSV and JSON files named after the domain
 * and a timestamp. Pages are streamed from the store in batches of EXPORT_BATCH_SIZE rows; all rows are
 * never loaded at once. The CSV's `issues` column lists each page's issue ids.
 */
export function exportResults(
  store: Store,
  sessionId: number,
  domain: string,
  outDir: string = process.cwd(),
  query: PageQuery = {},
): { csvPath: string; jsonPath: string } {
  const session = flushedSession(store, sessionId);
  const baseName = exportBaseName(domain);
  const csvPath = `${outDir}/${baseName}.csv`;
  const jsonPath = `${outDir}/${baseName}.json`;

  const pending = (
    store.db
      .prepare("SELECT COUNT(*) AS n FROM queue WHERE session_id = ? AND state != 'handled'")
      .get(sessionId) as { n: number }
  ).n;
  const stats = rebuildStats(store, sessionId, pending);

  exportToCsv(
    store.pages.iterate(sessionId, EXPORT_BATCH_SIZE, query),
    csvPath,
    store.path,
    sessionId,
    (url) => store.issues.idsForUrl(sessionId, url),
  );
  exportToJson(
    {
      id: session.id,
      startUrl: session.startUrl,
      options: session.options,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
    },
    stats,
    store.pages.iterate(sessionId, EXPORT_BATCH_SIZE, query),
    jsonPath,
    store.path
  );

  return { csvPath, jsonPath };
}

/** Every issue row of the session, to `<base>-issues.csv`. */
export function exportIssues(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = `${outDir}/${exportBaseName(domain)}-issues.csv`;
  writeIssuesCsv(store.issues.iterateAll(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** Every image URL of the session, to `<base>-images.csv`. */
export function exportImages(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = `${outDir}/${exportBaseName(domain)}-images.csv`;
  writeImagesCsv(store.images.iterate(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** Internal links to 4xx/5xx pages, to `<base>-broken-links.csv`. */
export function exportBrokenLinks(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = `${outDir}/${exportBaseName(domain)}-broken-links.csv`;
  writeBrokenLinksCsv(store.links.brokenLinks(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The redirect chains of the last analysis, to `<base>-redirects.csv`. */
export function exportRedirects(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = `${outDir}/${exportBaseName(domain)}-redirects.csv`;
  writeRedirectsCsv(iterateChains(store, sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The issue counts by category, as Markdown, to `<base>-issues.md`. */
export function exportIssuesSummary(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  const session = flushedSession(store, sessionId);
  const path = `${outDir}/${exportBaseName(domain)}-issues.md`;
  fs.writeFileSync(path, renderIssuesMarkdown(store.issues.counts(sessionId), { startUrl: session.startUrl, sessionId }));
  return path;
}
