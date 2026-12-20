import fs from 'fs';
import type { CrawlOptions, CrawlStats, PageData } from '../crawler/types.js';
import { absoluteScreenshot } from '../storage/paths.js';
import { EXPORT_BATCH_SIZE } from './csv.js';

export interface JsonSessionMeta {
  id: number;
  startUrl: string;
  options: CrawlOptions;
  startedAt: number | null;
  endedAt: number | null;
}

/**
 * Write `{ session, stats, pages: [...] }`, streaming the pages array: each batch of
 * EXPORT_BATCH_SIZE rows is serialized and written on its own. The database path and `session.id`
 * give each screenshot's absolute path.
 */
export function exportToJson(
  session: JsonSessionMeta,
  stats: CrawlStats,
  pages: Iterable<PageData>,
  outputPath: string,
  dbPath: string
): void {
  const fd = fs.openSync(outputPath, 'w');
  try {
    const head = JSON.stringify({ session, stats }, null, 2);
    // Reopen the object to append the pages array.
    fs.writeSync(fd, `${head.slice(0, head.lastIndexOf('}')).trimEnd()},\n  "pages": [`);
    let batch: string[] = [];
    let first = true;
    const write = () => {
      if (batch.length === 0) return;
      fs.writeSync(fd, `${first ? '' : ','}\n    ${batch.join(',\n    ')}`);
      first = false;
      batch = [];
    };
    for (const page of pages) {
      // The MinHash signature is binary (a Uint8Array would serialize as a 256-key object) and only the analysis reads it.
      const fields: Partial<typeof page> = { ...page };
      delete fields.contentMinhash;
      batch.push(
        JSON.stringify({
          ...fields,
          screenshot: absoluteScreenshot(dbPath, session.id, page),
        })
      );
      if (batch.length >= EXPORT_BATCH_SIZE) write();
    }
    write();
    fs.writeSync(fd, first ? ']\n}\n' : '\n  ]\n}\n');
  } finally {
    fs.closeSync(fd);
  }
}
