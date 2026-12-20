# F39 site structure view: implementation plan

> Execute with superpowers:executing-plans (native). Spec: `docs/superpowers/specs/2026-12-20-site-structure-design.md`

**Goal:** browse a crawl by folder, see its depth, and export the structure.

## Global constraints

- No migration. Only bound parameters reach SQL. Nothing loads every row into memory except folder totals in the HTML export.
- Crawled text is sanitized on screen and escaped in HTML and XML. The HTML export has no script and a CSP that allows none.

## Review focus

1. URLs with `/` in the query, percent signs, `%`/`_` wildcards, non-ASCII hosts, ports, http next to https, and `a-b/` beside `a/`: each lands in the right folder, and a folder's count equals the rows its Pages filter shows.
2. A title or URL holding `<script>`, quotes, `]]>` or control characters: harmless in the HTML, and the GraphML stays well-formed.
3. 100,000 pages in one folder: the view opens in about a second and scrolls smoothly.
4. A crawl that is still running: open folders, selection and scroll survive a refresh, also when a folder's rank changes.
5. A session from an older version: the view, depths and exports work.

## Task 1: folder queries

`src/storage/structure.ts`: `StructureRepo` with `children(sessionId, folder: string | null, limit): { entries: StructureEntry[]; total: number }`, `StructureEntry = { url, name, isFolder, urls, indexable, issues, warnings }`; `PageQuery.folder`. Tests: folder rules above, counts equal `pages.count({ folder })`, limits, issue types.

- [ ] Red, green, commit `feat: count URLs and issues by folder`.

## Task 2: the view

`src/components/structure-view-model.ts` (pure: visible rows from open folders, keys), `structure-view.tsx`, `tab-line`, `view-state`, `app.tsx`. Tests: model, rendering, app keys (open, close, drill, detail, refresh).

- [ ] Red, green, commit `feat: browse a crawl by folder`.

## Task 3: crawl depth in the sidebar

`CrawlStats.depths?: Record<string, number>`; engine, `rebuildStats`, `buildStatRows`. Tests: engine and rebuild agree; old stats without it.

- [ ] Red, green, commit `feat: show how deep the crawl goes`.

## Task 4: exports and docs

`src/export/{structure-html,graphml}.ts`, menu, CLI help, README, roadmap. Tests: well-formed XML (parsed), escaping, totals, limits.

- [ ] Red, green, full suite, commit `feat: export the site structure and link graph`.
