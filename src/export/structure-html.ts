/** The site structure as one web page to hand over: totals, depths and the folder tree. No scripts, no requests. */
import type { StructureEntry } from '../storage/structure.js';
import { rebuildStats } from '../storage/stats.js';
import type { Store } from '../storage/store.js';
import { escapeXml } from './reports.js';

export interface StructureHtmlLimits {
  /** Entries listed per folder. */
  perFolder?: number;
  /** Entries listed altogether: no more folders are opened past it. */
  rows?: number;
}

/** Folders nested deeper than this are not opened: such paths come from broken relative links. */
const MAX_NESTING = 30;
/** More than any crawl has origins. */
const ALL = 1_000_000_000;

interface Folder {
  entries: StructureEntry[];
  /** Entries it holds that are not listed; null when it was not opened. */
  more: number | null;
}

/** Read the tree level by level, so that a limit cuts the deepest folders first. */
function readTree(store: Store, sessionId: number, origins: StructureEntry[], perFolder: number, maxRows: number): Map<string, Folder> {
  const folders = new Map<string, Folder>();
  let rows = origins.length;
  let level = origins;
  for (let depth = 0; depth < MAX_NESTING && level.length > 0; depth++) {
    const next: StructureEntry[] = [];
    for (const folder of level) {
      if (!folder.isFolder) continue;
      if (rows >= maxRows) return folders;
      const { entries, total } = store.structure.children(sessionId, folder.url, perFolder);
      folders.set(folder.url, { entries, more: total - entries.length });
      rows += entries.length;
      next.push(...entries);
    }
    level = next;
  }
  return folders;
}

const count = (n: number) => n.toLocaleString('en-US');
const percent = (part: number, whole: number) => (whole > 0 ? Math.max(0.5, (100 * part) / whole) : 0).toFixed(1);
const bar = (part: number, whole: number) => `<span class="track"><span class="bar" style="width:${percent(part, whole)}%"></span></span>`;

function rowCells(entry: StructureEntry, name: string, siblings: number, isFolder: boolean): string {
  const text = escapeXml(name);
  const label = !isFolder && /^https?:/.test(entry.url)
    ? `<a href="${escapeXml(entry.url)}" rel="noopener noreferrer">${text}</a>`
    : text;
  const share = `${count(entry.urls)} of the ${count(siblings)} URLs in the folder above`;
  return `<span class="name" title="${escapeXml(entry.url)}">${label}</span><span title="${share}">${bar(entry.urls, siblings)}</span>` +
    `<span class="n urls">${count(entry.urls)}</span><span class="n">${count(entry.indexable)}</span>` +
    `<span class="n">${count(entry.issues)}</span><span class="n">${count(entry.warnings)}</span>`;
}

function entryHtml(entry: StructureEntry, parentUrls: number, folders: Map<string, Folder>, depth: number, open: boolean): string {
  const style = `style="--d:${depth}"`;
  const folder = entry.isFolder ? folders.get(entry.url) : undefined;
  // A folder that holds one page is shown as that page: `/product/123/` is an address, not a part of the site.
  const only = folder?.more === 0 && folder.entries.length === 1 ? folder.entries[0]! : undefined;
  if (only && !only.isFolder && depth > 0) {
    const name = entry.name + (only.name === './' ? '' : only.name);
    return `<div class="row" ${style}>${rowCells(only, name, parentUrls, false)}</div>\n`;
  }
  if (!entry.isFolder || (!folder && entry.urls === 1)) return `<div class="row" ${style}>${rowCells(entry, entry.name, parentUrls, entry.isFolder)}</div>\n`;
  const inside = folder
    ? folder.entries.map((e) => entryHtml(e, entry.urls, folders, depth + 1, false)).join('') + moreHtml(folder.more ?? 0, depth + 1)
    : `<p class="more" style="--d:${depth + 1}">Contents not listed</p>\n`;
  return `<details${open ? ' open' : ''}><summary class="row" ${style}>${rowCells(entry, entry.name, parentUrls, true)}</summary>\n${inside}</details>\n`;
}

const moreHtml = (more: number, depth: number) => (more > 0 ? `<p class="more" style="--d:${depth}">${count(more)} more not listed</p>\n` : '');

const STYLE = `
:root{color-scheme:light dark;--surface:#fff;--text:#191919;--muted:#666;--line:#e4e4e4;--hover:#f5f5f5;--bar:#257de0}
@media(prefers-color-scheme:dark){:root{--surface:#191919;--text:#efefef;--muted:#9c9c9c;--line:#383838;--hover:#242424;--bar:#338ced}}
*{box-sizing:border-box}
body{margin:0 auto;padding:2rem 1.25rem 4rem;max-width:72rem;background:var(--surface);color:var(--text);font:15px/1.5 system-ui,sans-serif}
h1{font-size:1.5rem;margin:0;overflow-wrap:anywhere}h2{font-size:1.1rem;margin:2.5rem 0 .75rem}
.sub,.more,.note,th,.head,dt{color:var(--muted)}
.totals{display:flex;flex-wrap:wrap;gap:1rem 3rem;margin:1.5rem 0 0}.totals div{display:flex;flex-direction:column-reverse}
.totals dd{margin:0;font-size:1.75rem;font-weight:600}
.depths{border-collapse:collapse;width:100%;max-width:36rem}.depths th{font-weight:400;text-align:left;padding:.15rem 1rem .15rem 0;white-space:nowrap}
.depths td{padding:.15rem 0}.depths .b{width:100%}.depths .n{padding:.15rem 0 .15rem 1rem;text-align:right}
.n{text-align:right;font-variant-numeric:tabular-nums}
.track{display:block;height:.75rem}.bar{display:block;height:100%;background:var(--bar);border-radius:0 4px 4px 0}
.scroll{overflow-x:auto}.tree{min-width:44rem}
.row{display:grid;grid-template-columns:minmax(14rem,1fr) 8rem 5rem 5rem 5rem 5rem;gap:0 1rem;align-items:center;padding:.2rem .25rem;border-bottom:1px solid var(--line)}
.row:hover{background:var(--hover)}summary{cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}
.name{padding-left:calc(var(--d,0)*1.25rem + 1.25rem);overflow-wrap:anywhere;position:relative}
summary .name{font-weight:600}summary .name::before{content:"▸";position:absolute;margin-left:-1.1rem;color:var(--muted);font-weight:400}
details[open]>summary .name::before{content:"▾"}
.more{margin:0;padding:.2rem .25rem .2rem calc(var(--d,0)*1.25rem + 1.5rem)}
a{color:inherit;text-decoration-color:var(--muted);text-underline-offset:.15em}
`;

export function structureHtml(store: Store, sessionId: number, { perFolder = 200, rows = 20_000 }: StructureHtmlLimits = {}): string {
  const session = store.sessions.get(sessionId)!;
  const all = store.structure.children(sessionId, null, ALL).entries;
  const sum = (of: (e: StructureEntry) => number) => all.reduce((n, e) => n + of(e), 0);
  const urls = sum((e) => e.urls);
  const origins = all.slice(0, perFolder);
  const folders = readTree(store, sessionId, origins, perFolder, rows);
  const depths = Object.entries(rebuildStats(store, sessionId, 0).depths ?? {}).sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10));
  const deepest = Math.max(0, ...depths.map(([, n]) => n));
  const title = `Site structure of ${escapeXml(session.startUrl)}`;
  const total = (label: string, n: number) => `<div><dt>${label}</dt><dd>${count(n)}</dd></div>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${title}</h1>
<p class="sub">Crawled ${new Date(session.startedAt ?? session.updatedAt).toISOString().slice(0, 10)} with MumblingToad</p>
<dl class="totals">${total('URLs', urls)}${total('Indexable', sum((e) => e.indexable))}${total('Issues', sum((e) => e.issues))}${total('Warnings', sum((e) => e.warnings))}</dl>
<h2>Pages by crawl depth</h2>
<p class="note">Depth is the number of links followed from the start page.</p>
<table class="depths"><thead><tr><th scope="col">Depth</th><th scope="col"></th><th scope="col" class="n">Pages</th></tr></thead><tbody>
${depths.map(([depth, n]) => `<tr title="Depth ${depth}: ${count(n)}"><th scope="row">${depth}</th><td class="b">${bar(n, deepest)}</td><td class="n">${count(n)}</td></tr>`).join('\n')}
</tbody></table>
<h2>Folders</h2>
<p class="note">Click a folder to open it. A page with several issues counts once for each.</p>
<div class="scroll"><div class="tree">
<div class="head row"><span>Address</span><span>Share of folder</span><span class="n">URLs</span><span class="n">Indexable</span><span class="n">Issues</span><span class="n">Warnings</span></div>
${origins.map((e) => entryHtml(e, urls, folders, 0, origins.length === 1)).join('')}${moreHtml(all.length - origins.length, 0)}${all.length === 0 ? '<p class="more">No pages</p>\n' : ''}</div></div>
</body>
</html>
`;
}
