import { stringify } from 'csv-stringify/sync';
import fs from 'fs';
import type { RedirectChain } from '../analysis/redirect-chains.js';
import { CATEGORY_LABELS, compareIssues, ISSUE_BY_ID } from '../analysis/issues/registry.js';
import type { IssueCategory, IssueDef } from '../analysis/issues/types.js';
import { AXE_RULES } from '../analysis/issues/axe-rules.js';
import type { AccessibilityResult, SpellingResult } from '../crawler/types.js';
import type { ImageRow } from '../storage/images.js';
import type { CustomRow } from '../storage/custom.js';
import type { CompareRow } from '../storage/compare.js';
import type { SitemapRecord } from '../storage/sitemaps.js';
import { EXPORT_BATCH_SIZE } from './csv.js';

/**
 * Write `rows` as CSV under `columns`: the header once, then batches of EXPORT_BATCH_SIZE rows. Every
 * cell is formula-escaped (crawled values come from arbitrary sites).
 */
function writeCsv<T>(rows: Iterable<T>, path: string, columns: string[], toRecord: (row: T) => unknown[]): void {
  const fd = fs.openSync(path, 'w');
  try {
    fs.writeSync(fd, stringify([columns]));
    let batch: unknown[][] = [];
    const write = () => {
      if (batch.length === 0) return;
      fs.writeSync(fd, stringify(batch, { escape_formulas: true }));
      batch = [];
    };
    for (const row of rows) {
      batch.push(toRecord(row));
      if (batch.length >= EXPORT_BATCH_SIZE) write();
    }
    write();
  } finally {
    fs.closeSync(fd);
  }
}

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/** Every issue row with its registry fields. Ids missing from the registry get empty type, priority, category and issue. */
export function writeIssuesCsv(
  rows: Iterable<{ issueId: string; url: string; detail: string | null }>,
  path: string,
): void {
  writeCsv(rows, path, ['issue_id', 'type', 'priority', 'category', 'issue', 'url', 'detail'], (r) => {
    const def = ISSUE_BY_ID.get(r.issueId);
    return [r.issueId, def?.type ?? '', def?.priority ?? '', def?.category ?? '', def?.title ?? '', r.url, r.detail ?? ''];
  });
}

/** One row per image URL: its fetched response (blank when never fetched) and how pages use it. */
export function writeImagesCsv(rows: Iterable<ImageRow>, path: string): void {
  writeCsv(rows, path, ['url', 'status', 'content_type', 'size_bytes', 'redirect_url', 'pages', 'no_alt', 'alt'], (r) => [
    r.url, r.statusCode ?? '', r.contentType, r.sizeBytes ?? '', r.redirectUrl ?? '', r.pages, r.noAlt, r.alt ?? '',
  ]);
}

/** One row per page with custom values: its URL, then each rule's raw value (a search's match count). */
export function writeCustomCsv(rows: Iterable<CustomRow>, names: readonly string[], path: string): void {
  writeCsv(rows, path, ['url', ...names], (r) => [r.url, ...names.map((n) => r.values[n] ?? '')]);
}

/** One row per word and language, with the suggestion of its first page; the most widespread words first. */
export function writeSpellingCsv(pages: Iterable<{ url: string; result: SpellingResult }>, path: string): void {
  const words = new Map<string, SpellingResult['words'][number] & { pages: number; language: string; url: string }>();
  for (const { url, result } of pages) {
    for (const { word, count, suggestion } of result.words) {
      const key = `${result.language} ${word}`;
      const seen = words.get(key);
      if (seen) {
        seen.pages++;
        seen.count += count;
      } else words.set(key, { word, count, suggestion, pages: 1, language: result.language, url });
    }
  }
  const rows = [...words.values()].sort((a, b) => b.pages - a.pages || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
  writeCsv(rows, path, ['word', 'suggestion', 'pages', 'occurrences', 'language', 'example_url'], (r) => [
    r.word, r.suggestion ?? '', r.pages, r.count, r.language, r.url,
  ]);
}

/** One row per page and accessibility rule it breaks. A rule this version doesn't know keeps its name only. */
export function writeAccessibilityCsv(pages: Iterable<{ url: string; result: AccessibilityResult }>, path: string): void {
  const rules = new Map(AXE_RULES.map((r) => [r.id, r]));
  function* rows() {
    for (const { url, result } of pages) for (const v of result.violations) yield { url, engine: result.engine, ...v };
  }
  writeCsv(rows(), path, ['url', 'rule', 'impact', 'wcag', 'problem', 'elements', 'sample', 'engine', 'help'], (r) => {
    const rule = rules.get(r.rule);
    return [r.url, r.rule, rule?.impact ?? '', rule ? (rule.wcag ?? 'best practice') : '', rule?.help ?? '', r.count, r.samples[0] ?? '', r.engine, rule?.url ?? ''];
  });
}

/** One row per comparison row. */
export function writeCompareCsv(rows: Iterable<CompareRow>, path: string): void {
  writeCsv(rows, path, ['kind', 'url', 'details', 'issue_id', 'issue', 'priority'], (r) => [
    r.kind, r.url, r.details, r.issueId ?? '', r.issueTitle ?? '', r.priority ?? '',
  ]);
}

/** One row per sitemap read. */
export function writeSitemapsCsv(rows: Iterable<SitemapRecord>, path: string): void {
  writeCsv(rows, path, ['url', 'status', 'fetch_status', 'urls', 'size_bytes', 'index', 'parent', 'over_limit', 'error'], (r) => [
    r.url, r.statusCode ?? '', r.fetchStatus, r.urlCount, r.sizeBytes ?? '', yesNo(r.isIndex), r.parentUrl ?? '', yesNo(r.overLimit),
    r.errorMessage ?? '',
  ]);
}

/** Text for XML or HTML, as content or in a quoted attribute, without the characters XML can't hold. */
export const escapeXml = (s: string): string =>
  s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** A sitemap protocol document: a `urlset` of page URLs, or a `sitemapindex` of sitemap URLs. */
export function sitemapXml(kind: 'urlset' | 'sitemapindex', locs: readonly string[]): string {
  const entry = kind === 'urlset' ? 'url' : 'sitemap';
  const body = locs.map((l) => `  <${entry}><loc>${escapeXml(l)}</loc></${entry}>\n`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${kind} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}</${kind}>\n`;
}

/** Internal links to 4xx/5xx pages. */
export function writeBrokenLinksCsv(
  rows: Iterable<{ source: string; target: string; anchor: string; status: number }>,
  path: string,
): void {
  writeCsv(rows, path, ['source', 'target', 'anchor', 'status'], (r) => [r.source, r.target, r.anchor, r.status]);
}

/** One row per redirect chain; a loop has no final URL. */
export function writeRedirectsCsv(chains: Iterable<RedirectChain>, path: string): void {
  writeCsv(chains, path, ['start', 'hops', 'final', 'final_status', 'loop', 'temporary'], (c) => [
    c.startUrl,
    c.hops,
    c.isLoop ? '' : (c.finalUrl ?? ''),
    c.finalStatusCode ?? '',
    yesNo(c.isLoop),
    yesNo(c.hasTemporary),
  ]);
}

/**
 * `text` as plain Markdown text on one line: line breaks become spaces, and the characters that start
 * markup (emphasis, code, links, HTML, headings, table cells, entities) are backslash-escaped.
 */
function escapeMarkdown(text: string): string {
  return text.replace(/\r\n|[\r\n]/g, ' ').replace(/[\\`*_[\]<>#|&~]/g, '\\$&');
}

/**
 * A Markdown summary of the session's issue counts: one section per category with hits (in IssueCategory
 * order), each a table sorted by compareIssues and a bullet per issue with its description. Ids missing
 * from the registry are left out.
 */
export function renderIssuesMarkdown(counts: Map<string, number>, meta: { startUrl: string; sessionId: number }): string {
  const byCategory = new Map<IssueCategory, { def: IssueDef; n: number }[]>();
  for (const category of Object.keys(CATEGORY_LABELS) as IssueCategory[]) byCategory.set(category, []);
  for (const [id, n] of counts) {
    const def = ISSUE_BY_ID.get(id);
    if (def && n > 0) byCategory.get(def.category)!.push({ def, n });
  }

  const out = [`# Issues summary: ${escapeMarkdown(meta.startUrl)}`, '', `Session ${meta.sessionId}.`, ''];
  let any = false;
  for (const [category, hits] of byCategory) {
    if (hits.length === 0) continue;
    any = true;
    hits.sort((a, b) => compareIssues(a.def, b.def));
    out.push(`## ${CATEGORY_LABELS[category]}`, '', '| Issue | Type | Priority | URLs |', '| --- | --- | --- | ---: |');
    for (const { def, n } of hits) out.push(`| ${escapeMarkdown(def.title)} | ${def.type} | ${def.priority} | ${n} |`);
    out.push('');
    for (const { def } of hits) out.push(`- **${escapeMarkdown(def.title)}**: ${escapeMarkdown(def.description)}`);
    out.push('');
  }
  if (!any) out.push('No issues found.', '');
  return out.join('\n');
}
