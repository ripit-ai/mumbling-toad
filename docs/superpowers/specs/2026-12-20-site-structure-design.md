# F39: site structure view

Roadmap item F39. Decisions were made by the implementer under the standing instruction "use your best judgement"; the ones worth checking are marked **Call**.

## Why

"Which part of the site is the problem in?" A flat table can't answer it. People also have to explain structure to stakeholders who will never open a terminal.

## Goals

- A folder tree of the crawled URLs, with the number of URLs and issues in each folder, browsable like `ncdu`.
- From any folder, one key shows its pages in the Pages view, where every filter, sort and export already works.
- How deep the site is, at a glance.
- Files to hand over: a web page showing the structure, and the link graph for graph tools.

Not goals: drawing graphs in the terminal, a force-directed graph in the web page, a tree by click path.

## Approaches

1. **Folders from URLs, read from the database one folder at a time (chosen).** No new data, works for old sessions, and memory stays small on large sites.
2. Build the whole tree in memory. Simpler code, but slow to open and heavy at a million URLs, and rebuilt on every refresh of a running crawl.
3. Tree by click path (each page under the first page that linked to it), as Screaming Frog's crawl tree. Depends on crawl order and is hard to read; the GraphML export carries the links for those who want this.

## Behaviour

**Folders.** A URL belongs to the folder up to its last `/` before any `?`. `https://e.com/blog/post?x=a/b` is `post?x=a/b` in `blog/`. The top level is origins, such as `https://e.com/`. `/blog` (a page) and `/blog/` (a folder) are different things and both show. A folder's own page (`/blog/` itself) shows in it as `./`. Every row of the crawl counts: redirects, errors and URLs blocked by robots.txt too.

**View.** `6` opens **Structure**. Columns: name (indented, `▸` closed, `▾` open), a bar with the share of the parent folder, URLs, Indexable, Issues, Warnings. Issues and Warnings count the hits of those types, so one page can count several times. Folders come first, largest first; then pages by address. The origins start open when there is just one, or one has 90% of the URLs.

- `↑ ↓ PgUp PgDn Home End`: move. `→`: open; on an open folder, go in. `←`: close, or go to the parent.
- `Enter` on a folder: the Pages view filtered to that folder (like drilling into an issue). On a page: its detail. `Space` opens and closes.
- A folder shows at most 500 entries, then `… 1,234 more`; Enter on that shows the folder in Pages.
- The footer shows the full URL and the key hints.
- While crawling, counts refresh every 10 seconds at most, less often when reading takes long; open folders and the selection stay.

**Folder filter.** `PageQuery.folder` is a URL prefix. The filter chain shows it, `x` clears it, `e` exports it.

**Depth.** The sidebar gets **Crawl Depth**: one line per depth with a bar and the number of pages, depths past 10 together as `11+`. It counts fetched pages. Not shown while everything is at depth 0 (a list crawl).

**Exports** (`E` menu and `--export`):
- `structure`: `-structure.html`, one self-contained page without scripts or outside requests: totals, the depth histogram, and the folder tree with counts, foldable. At most 200 pages are listed per folder. **Call:** this is the hand-over file, so it aims to be readable, not complete.
- `graphml`: `-links.graphml`, the link graph for Gephi, yEd or Cytoscape: one node per crawled URL (url, title, status, depth, indexable, inlinks, link score) and one edge per pair of pages linked by internal hyperlinks or redirects (type, number of links, nofollow if all are).

## Left to the builder

Colours, bar width, exact HTML styling.
