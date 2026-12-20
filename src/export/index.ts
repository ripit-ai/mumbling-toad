import fs from 'fs';
import { join } from 'node:path';
import { iterateChains } from '../analysis/redirect-chains.js';
import { exportToCsv, CSV_COLUMNS, EXPORT_BATCH_SIZE } from './csv.js';
import { writeGraphml } from './graphml.js';
import { exportToJson } from './json.js';
import { structureHtml } from './structure-html.js';
import {
  renderIssuesMarkdown, writeAccessibilityCsv, writeSpellingCsv, sitemapXml, writeBrokenLinksCsv, writeCompareCsv, writeCustomCsv, writeImagesCsv, writeIssuesCsv, writeRedirectsCsv, writeSitemapsCsv,
} from './reports.js';
import { hideDirectValues } from '../credentials/spec.js';
import { rebuildStats } from '../storage/stats.js';
import { customColumns } from '../components/custom-view-model.js';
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
  const csvPath = join(outDir, `${baseName}.csv`);
  const jsonPath = join(outDir, `${baseName}.json`);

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
      options: { ...session.options, auth: session.options.auth && hideDirectValues(session.options.auth) },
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
  const path = join(outDir, `${exportBaseName(domain)}-issues.csv`);
  writeIssuesCsv(store.issues.iterateAll(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** Every image URL of the session, to `<base>-images.csv`. */
export function exportImages(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-images.csv`);
  writeImagesCsv(store.images.iterate(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** Every sitemap read, to `<base>-sitemaps.csv`. */
export function exportSitemaps(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-sitemaps.csv`);
  writeSitemapsCsv(store.sitemaps.list(sessionId), path);
  return path;
}

/** URLs per generated sitemap file (the protocol's limit). */
export const XML_SITEMAP_MAX_URLS = 50_000;

/**
 * An XML sitemap of the indexable 200 HTML pages, to `<base>-sitemap.xml`. Past `maxPerFile` URLs it is
 * split into `<base>-sitemap-N.xml` files and a `<base>-sitemap-index.xml` whose locs put those files at the
 * site's root (`origin` of `startUrl`). Returns the path of the sitemap, or of the index.
 */
export function exportXmlSitemap(
  store: Store,
  sessionId: number,
  startUrl: string,
  domain: string,
  outDir: string = process.cwd(),
  maxPerFile: number = XML_SITEMAP_MAX_URLS,
): string {
  flushedSession(store, sessionId);
  const base = exportBaseName(domain);
  const parts: string[][] = [[]];
  for (const url of store.sitemaps.indexableUrls(sessionId, EXPORT_BATCH_SIZE)) {
    if (parts[parts.length - 1]!.length >= maxPerFile) parts.push([]);
    parts[parts.length - 1]!.push(url);
  }
  if (parts.length === 1) {
    const path = join(outDir, `${base}-sitemap.xml`);
    fs.writeFileSync(path, sitemapXml('urlset', parts[0]!));
    return path;
  }
  const origin = new URL(startUrl).origin;
  const names = parts.map((urls, i) => {
    const name = `${base}-sitemap-${i + 1}.xml`;
    fs.writeFileSync(join(outDir, name), sitemapXml('urlset', urls));
    return name;
  });
  const path = join(outDir, `${base}-sitemap-index.xml`);
  fs.writeFileSync(path, sitemapXml('sitemapindex', names.map((n) => `${origin}/${n}`)));
  return path;
}

/** Internal links to 4xx/5xx pages, to `<base>-broken-links.csv`. */
export function exportBrokenLinks(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-broken-links.csv`);
  writeBrokenLinksCsv(store.links.brokenLinks(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The redirect chains of the last analysis, to `<base>-redirects.csv`. */
export function exportRedirects(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-redirects.csv`);
  writeRedirectsCsv(iterateChains(store, sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The issue counts by category, as Markdown, to `<base>-issues.md`. */
export function exportCustom(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  const session = flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-custom.csv`);
  writeCustomCsv(store.custom.iterate(sessionId, EXPORT_BATCH_SIZE), customColumns(session.options).map((c) => c.name), path);
  return path;
}

/** The accessibility rules each page breaks, to `<base>-accessibility.csv`. */
export function exportAccessibility(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-accessibility.csv`);
  writeAccessibilityCsv(store.pages.iterateAccessibility(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The words in no dictionary across the site, to `<base>-spelling.csv`. */
export function exportSpelling(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-spelling.csv`);
  writeSpellingCsv(store.pages.iterateSpelling(sessionId, EXPORT_BATCH_SIZE), path);
  return path;
}

/** The site structure as a web page, to `<base>-structure.html`. */
export function exportStructure(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-structure.html`);
  fs.writeFileSync(path, structureHtml(store, sessionId));
  return path;
}

/** The link graph, to `<base>-links.graphml`. */
export function exportGraphml(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-links.graphml`);
  writeGraphml(store, sessionId, path);
  return path;
}

/** A comparison with session `baselineId`, to `<base>-compare.csv`: every change row, then every new and fixed issue row. */
export function exportCompare(store: Store, sessionId: number, baselineId: number, domain: string, outDir: string = process.cwd()): string {
  flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-compare.csv`);
  function* rows() {
    for (const kind of ['changes', 'new-issues', 'fixed-issues'] as const) yield* store.compare.iterate(sessionId, baselineId, kind);
  }
  writeCompareCsv(rows(), path);
  return path;
}

/** The issue counts by category, as Markdown, to `<base>-issues.md`. */
export function exportIssuesSummary(store: Store, sessionId: number, domain: string, outDir: string = process.cwd()): string {
  const session = flushedSession(store, sessionId);
  const path = join(outDir, `${exportBaseName(domain)}-issues.md`);
  fs.writeFileSync(path, renderIssuesMarkdown(store.issues.counts(sessionId), { startUrl: session.startUrl, sessionId }));
  return path;
}

/** A whole-session export: the `E` menu's choices and headless mode's `--export` ids. */
export type ExportChoice =
  | 'pages' | 'issues' | 'images' | 'sitemaps' | 'xml-sitemap' | 'broken-links' | 'redirects' | 'issues-summary' | 'custom' | 'accessibility'
  | 'structure' | 'graphml' | 'spelling';

export const EXPORT_CHOICE_IDS: readonly ExportChoice[] = [
  'pages', 'issues', 'images', 'sitemaps', 'xml-sitemap', 'broken-links', 'redirects', 'issues-summary', 'custom', 'accessibility',
  'structure', 'graphml', 'spelling',
];

/** Write one whole-session export to `outDir`; the paths written (pages writes a CSV and a JSON file). */
export function exportChoice(
  store: Store,
  sessionId: number,
  choice: ExportChoice,
  domain: string,
  outDir: string = process.cwd(),
): string[] {
  switch (choice) {
    case 'pages': {
      const { csvPath, jsonPath } = exportResults(store, sessionId, domain, outDir, {});
      return [csvPath, jsonPath];
    }
    case 'issues': return [exportIssues(store, sessionId, domain, outDir)];
    case 'images': return [exportImages(store, sessionId, domain, outDir)];
    case 'sitemaps': return [exportSitemaps(store, sessionId, domain, outDir)];
    case 'xml-sitemap': return [exportXmlSitemap(store, sessionId, store.sessions.get(sessionId)!.startUrl, domain, outDir)];
    case 'broken-links': return [exportBrokenLinks(store, sessionId, domain, outDir)];
    case 'redirects': return [exportRedirects(store, sessionId, domain, outDir)];
    case 'issues-summary': return [exportIssuesSummary(store, sessionId, domain, outDir)];
    case 'accessibility': return [exportAccessibility(store, sessionId, domain, outDir)];
    case 'structure': return [exportStructure(store, sessionId, domain, outDir)];
    case 'graphml': return [exportGraphml(store, sessionId, domain, outDir)];
    case 'spelling': return [exportSpelling(store, sessionId, domain, outDir)];
    case 'custom': return [exportCustom(store, sessionId, domain, outDir)];
  }
}
