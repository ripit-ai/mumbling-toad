import { exportToCsv, CSV_COLUMNS, EXPORT_BATCH_SIZE } from './csv.js';
import { exportToJson } from './json.js';
import { rebuildStats } from '../storage/stats.js';
import type { Store } from '../storage/store.js';

export { CSV_COLUMNS };

/**
 * Export a session to CSV and JSON files named after the domain and a timestamp. Pages are streamed
 * from the store in batches of EXPORT_BATCH_SIZE rows; all rows are never loaded at once.
 */
export function exportResults(
  store: Store,
  sessionId: number,
  domain: string,
  outDir: string = process.cwd()
): { csvPath: string; jsonPath: string } {
  const session = store.sessions.get(sessionId);
  if (!session) throw new Error(`Session ${sessionId} not found`);

  // Sanitize domain: remove protocol, replace special chars
  const sanitized = domain
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]/gi, '-')
    .toLowerCase();

  // Generate timestamp: YYYYMMDD-HHmmss
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15);

  const baseName = `${sanitized}-${timestamp}`;
  const csvPath = `${outDir}/${baseName}.csv`;
  const jsonPath = `${outDir}/${baseName}.json`;

  // Rows still in the write buffer belong in the export.
  store.buffer.flush();
  const pending = (
    store.db
      .prepare("SELECT COUNT(*) AS n FROM queue WHERE session_id = ? AND state != 'handled'")
      .get(sessionId) as { n: number }
  ).n;
  const stats = rebuildStats(store, sessionId, pending);

  exportToCsv(store.pages.iterate(sessionId, EXPORT_BATCH_SIZE), csvPath, store.path, sessionId);
  exportToJson(
    {
      id: session.id,
      startUrl: session.startUrl,
      options: session.options,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
    },
    stats,
    store.pages.iterate(sessionId, EXPORT_BATCH_SIZE),
    jsonPath,
    store.path
  );

  return { csvPath, jsonPath };
}
