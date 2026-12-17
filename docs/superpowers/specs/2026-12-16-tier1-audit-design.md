# Tier 1 audit features: design

Status: written unsupervised on 2026-12-16, on the user's instruction ("jump on tier 1 audit features, continue unsupervised using your best judgement"). Every decision below is the author's call; none is user-approved yet.

## Intent

Tier 0 made mumbling-toad a working crawler: SQLite sessions, scope, redirects, a link graph, and a post-crawl analysis phase. Tier 1 (roadmap F6–F17) turns that crawl data into an **audit**: a prioritized list of problems, each with the affected URLs, which can be filtered in the TUI and exported for a client. The guiding idea comes from the roadmap's F6: "It turns a table of data into a to-do list."

Success means a user can crawl a site, open an Issues view and see, for example, "4xx client errors (high): 12 URLs". Pressing Enter shows those 12 pages, page detail shows who links to each one, and `e` exports the list.

## Goals

- F6: an issue registry, an Issues view, and filtering pages by issue.
- F7–F15: the checks themselves, plus the extraction and storage they need.
- F16: views, search, quick filters and sort in the TUI.
- F17: exports of the current view, of issues, of broken links and of redirect chains, plus a Markdown issues summary.

## Non-goals

- **Per-issue overrides and configurable thresholds stored in a config file.** These depend on F33 (a config file), which doesn't exist yet. Thresholds live in one constants module (`src/analysis/issues/thresholds.ts`), so F33 can expose them later.
- **Custom export filename patterns and output folders** (F17's last bullet). They also wait for F33. Exports keep today's naming, next to the database.
- **Hiding or reordering columns.** Sorting is in scope; column customization is not.
- **Heading outline and skipped-level checks** (F10's optional part).
- **Links, Sitemaps and other views beyond Pages and Issues.** F16 names them, but Links needs its own design and Sitemaps is F18.

## Anti-goals

- Slowing the crawl noticeably. Issue checks are pure functions over a stored row, so they add no extra requests.
- Loading the whole session into memory. The page table is windowed from SQLite today (`store.pages.window`), and filters and sorts must stay SQL so that 100k-page sessions work.
- An Issues view that silently disagrees with the data. Issue counts always come from the same stored rows the filters use.

## Constraints

- Node 26, TypeScript, Ink 6, `node:sqlite`. Schema changes are appended to `MIGRATIONS` (next is version 4). Old sessions must still open. Columns added by the migration are NULL for old rows, and checks treat NULL as "not measured", not as "missing".
- There are no private-network restrictions (standing user rule). Scope rules are unchanged.
- Gates: tests pass, `tsc` error count ≤ 3 and lint problems ≤ 13 (the current baselines), and the build succeeds.
- The renderer path (JS rendering) and the HTTP path feed the same extractors, so new extraction must work on the rendered DOM too.

## Approaches considered

1. **Materialized issues table (chosen).** A `page_issues` table holds one row per (session, url, issue). Per-page checks run when a page row is written, so issues appear live during a crawl. Cross-page checks (duplicates, broken links, canonical targets, redirect chains, depth, link score) run as an analysis in the existing F5 phase. Counts are a `GROUP BY` and an issue filter is a join. Re-running analysis (`a`) recomputes every issue from stored rows, so changing thresholds in code and re-analysing an old session works.
2. **Issues as SQL predicates computed on read.** No storage and always consistent. But pixel widths, URL hygiene and directive parsing aren't expressible in SQL, so we'd need either computed columns for each one or JavaScript in the read path, which breaks windowed paging.
3. **Issues computed in memory at view time.** This is simplest, but it violates the "no whole session in memory" anti-goal.

Approach 1 keeps the crawl-time cost small (pure functions over the row) and fits the existing analysis phase, and filters stay SQL.

## Design

### Data model (migration 4)

The new `pages` columns are all nullable:

| Column | Meaning |
|---|---|
| `title_count`, `meta_description_count`, `h1_count`, `h2_count` | how many of each tag the page has |
| `h2` | the first H2's text (an `h1_2` column holds the second H1's text, so exports can show the first two, as Screaming Frog does) |
| `title_outside_head`, `meta_description_outside_head`, `canonical_outside_head` | 0/1 |
| `canonicals_json` | every `link[rel=canonical]` href in the HTML, in document order |
| `canonical_header` | the canonical from the HTTP `Link` header, or NULL |
| `directives_json` | the full parsed directive set (F12, see below) |
| `security_json` | `{ hsts, csp, xContentTypeOptions, xFrameOptions, referrerPolicy }` as booleans (header present), recorded for HTML pages |
| `mixed_content_json` | up to 20 `http:` resource URLs loaded by an `https:` page, plus a `count` |
| `insecure_form_count` | forms whose action resolves to `http:` (including forms on an `http:` page) |
| `unsafe_blank_count` | cross-origin `a[target=_blank]` links without `noopener` or `noreferrer` |
| `protocol_relative_count` | resource or link URLs starting with `//` |
| `link_score` | 0–100, from analysis |

`pages.canonical` stays (the first canonical, or else the header canonical) for compatibility.

The new `page_issues` table:

```
page_issues (session_id, url_id, issue_id TEXT, source TEXT ('page'|'analysis'), detail TEXT NULL,
             PRIMARY KEY (session_id, url_id, issue_id))
index (session_id, issue_id)
```

`detail` is a short value shown next to the issue, such as "68 chars, 612 px" or the target URL.

### Issue registry (F6)

`src/analysis/issues/` holds one module per category, each exporting definitions:

```ts
interface IssueDef {
  id: string;               // 'title-too-long'
  category: IssueCategory;  // 'response' | 'links' | 'titles' | 'descriptions' | 'headings' | 'canonicals'
                            // | 'directives' | 'urls' | 'security' | 'architecture'
  type: 'issue' | 'warning' | 'opportunity';
  priority: 'high' | 'medium' | 'low';
  title: string;            // 'Title over 60 characters'
  description: string;      // what it means
  howToFix: string;
  scope: 'page' | 'analysis';
  check?: (page: CheckPage) => string | null | false;  // page scope: detail string, null for "hit, no detail", false for no hit
}
```

- `CheckPage` is the set of fields `NewPage` and `PageData` share, including the new columns: `Omit<NewPage, never>` restricted to what checks read. Both the crawl write path (a `NewPage`) and the analysis re-check (a `PageData` read back) pass the type without conversion.
- **Page-scope** issues run in every page write path: the write buffer's page insert, and `insertPageIfAbsent` (robots-blocked rows). They are deleted and re-inserted when a page is re-written, for example on a requeue after a crash.
- **Analysis-scope** issues are produced by one new analysis, `issues`, which runs last in `ANALYSES`. In one transaction per batch it deletes all `source='analysis'` rows for the session and recomputes them with SQL, plus JavaScript where needed. It also re-runs every page check over the stored rows, so re-analysis picks up changed thresholds.
- Issues only apply to the pages they make sense for. Content checks (titles, headings and the like) apply to `fetch_status='ok'` HTML pages; response checks apply to all rows; and the "duplicate …" checks only compare indexable pages.
- `indexabilityReasons` is already a list. Its first entry stays the summary shown in the table.

### The checks (F7–F15)

The registry lists every issue with its exact id, type, priority, threshold and text. **Builder's call:** that list goes in the plan, following Screaming Frog's naming and the roadmap. The minimum set:

- **F7, response:** blocked by robots.txt; no response (network-error, render-error); 3xx; 4xx; 5xx; internal links to redirected URLs (analysis); redirect chains with more than one hop; redirect loops; redirects to a non-indexable final page (analysis).
- **F8, broken links:** "internal links to 4xx/5xx" (analysis, on the source pages). Detail: the count of broken targets. Page detail's inlinks list already exists. It gains a status column so broken sources are obvious.
- **F9, titles and descriptions:**
  - Titles: missing, duplicate (analysis), over 60 / under 30 characters, over 561 px / under 200 px, same as H1, multiple, outside `<head>`.
  - Descriptions: missing, duplicate, over 155 / under 70 characters, over 985 px, multiple, outside `<head>`.
  - Pixel width uses a static per-character width table for Arial: 20 px for titles, 14 px for descriptions, with the table measured in advance. Characters outside the table count as the average width.
  - Text is normalized (whitespace collapsed, trimmed, lowercased) for duplicate comparison.
- **F10, headings:** H1 missing, duplicate, over 70 characters, multiple, not the first heading. H2 missing, duplicate, over 70 characters, multiple. (Screaming Frog flags multiple H2s as info, so here it is a low-priority opportunity.)
- **F11, canonicals:**
  - Missing, self-referencing (informational, so it isn't listed as an issue but is filterable), canonicalized, multiple conflicting, relative, outside `<head>`, header canonical present, and header and HTML canonicals that disagree.
  - Analysis checks: canonical target not indexable (not 200, or noindex, or redirect), canonical chain (the target canonicalizes elsewhere), and unlinked canonical (the target has no hyperlink inlinks).
  - Canonical targets are stored as `canonical` link edges and enqueued if they are in scope (verify the current engine behaviour; add the enqueueing if it's missing).
- **F12, directives:**
  - `parseRobotsDirectives` grows into a full parser returning `{ noindex, nofollow, noarchive, nosnippet, noimageindex, notranslate, maxSnippet, maxImagePreview, maxVideoPreview, unavailableAfter }`, from meta robots, the crawler token meta, the `googlebot` and `bingbot` meta, and X-Robots-Tag. Prefixed values are recorded per bot.
  - Stored in `directives_json` as `{ all: {...}, googlebot?: {...}, bingbot?: {...} }`.
  - Issues: noindex, nofollow, none, nosnippet, noarchive, noimageindex, unavailable_after (warnings or informational), and "noindex in X-Robots-Tag only" (visible only in headers).
  - The noindex/nofollow behaviour the crawl uses (the meta robots setting) must not change. The existing parser tests are the guard.
- **F13, architecture:**
  - Ruling: PageRank may load the internal edge list into memory as typed arrays (`Int32Array` from/to, plus a url_id → index map). That is about 8 bytes per edge: a few million edges is tens of MB. The no-whole-session rule is about view rows, not this one analysis.
  - Crawl depth is already stored.
  - The analysis computes `link_score` with an iterative PageRank: damping 0.85, 20 iterations, internal hyperlink edges only, nofollow excluded, scaled 0–100 by a log scale normalized to the maximum.
  - Issues: depth over 5 (warning), only one unique inlink (opportunity), no internal inlinks / orphan (pages found only via redirect or canonical).
- **F14, URLs:** uppercase, underscores, non-ASCII, multiple slashes, repetitive path segments, parameters, spaces (`%20` or a raw space), over 115 characters, internal search pattern (`?q=`, `?s=`, `/search`). These are pure functions over the URL, and apply to internal pages only.
- **F15, security:**
  - Checks: HTTP URL, mixed content, form on an HTTP page, form posting to HTTP, unsafe cross-origin `target=_blank`, protocol-relative resource links, and missing HSTS (HTTPS pages only), CSP, X-Content-Type-Options, X-Frame-Options and Referrer-Policy.
  - The header checks are low-priority warnings.
  - Resources are taken from `img[src]`, `script[src]`, `link[rel=stylesheet][href]`, `iframe[src]`, `video[src]`, `audio[src]` and `source[src]`.

Header capture on non-HTML rows: 2xx non-HTML rows (PDFs and the like) skip the extractors today. They gain `x_robots_tag` and `directives_json` from the response headers, so directive issues (noindex, nofollow and so on) cover them. Security header checks stay HTML-only. Redirect and error rows store no directives.

Extractors: a new `ExtractedFields` shape carries the new fields, and `ExtractContext.response` gives the headers. Each new extractor is a small module in `src/crawler/extractors/`, following the existing pattern.

### TUI (F6, F16)

```
┌ [1] Pages  [2] Issues ─────────────────────────────── filter: 4xx client errors × ┐
│ /search: blog_                                                                     │
│ URL                         Status  Indexable  Title                               │
│ …                                                                                  │
└ / Search  f Filter  S Sort  Enter Detail  e Export  1/2 View  q Back ─────────────┘
```

- **Views:** `1` Pages (today's table), `2` Issues. The current view shows as a tab line above the table.
- **Issues view:** one row per issue that has at least one URL. Columns are Type, Priority, Category, Issue, URLs. Rows are sorted by priority, then type, then count. Enter on an issue switches to Pages, filtered by that issue. A side pane, or the detail on Enter with `d`, shows the description and how to fix it. **Builder's call:** keep it simple by putting the description in a two-line footer under the issue table for the selected row.
- **Search:** `/` opens a one-line input. It is a case-insensitive substring match on URL or title (SQL `LIKE` with escaping), applied on Enter and cleared with Esc.
- **Quick filters:** `F` (shift; `f` is already the table's follow key, and `g`/`G` are taken) opens a small menu: All, 2xx, 3xx, 4xx, 5xx, No response, Indexable, Non-indexable, HTML, Non-HTML. Filters combine with search and with an issue filter. The active filter chain shows in the tab line, and `x` clears all filters.
- **Sort:** `S` cycles the sort column through the visible table columns. Pressing `S` on the same column reverses the direction. The default is crawl order (`seq`). Sorting uses a whitelist of SQL expressions, with `seq` as a stable tiebreaker.
- **Paging stays SQL:** `store.pages.window(sessionId, offset, limit)` gains a `query: PageQuery` argument (`{ search?, statusClass?, indexable?, html?, issueId?, sort?, dir? }`). The table asks for rows by row index. Today's `seq > offset` path only works because seqs run 1..N, so it is kept only for the empty query (no filter, `seq` ascending). **Every other query uses `ORDER BY <sort>, seq LIMIT ? OFFSET ?`.** Ruling: SQLite OFFSET over 100k indexed rows costs tens of milliseconds, which is acceptable for a TUI; cursor paging would mean rewriting the table, and isn't worth it. Counts use the same WHERE clause.
- **Follow (`f`) during a live crawl with a query active:** with a `seq` ascending sort, it follows the last row of the filtered result. With any other sort, follow is turned off, and the status bar says so.
- **Text input owns the keyboard:** while the `/` search box or the filter menu is open, the app-level and table key handlers ignore input (the same pattern as the Options screen).
- **Page detail** gains an "Issues" section listing the page's issues (title and detail), and the inlinks list shows each source page's status.
- Key bindings must not collide with existing ones (`q s e o c p a v`, `f g G` in the table, Tab, arrows). The status bar hints show the new keys.

### Exports (F17)

- `e` exports **what's on screen**:
  - In Pages, the current filter, search and sort, as CSV. The JSON option stays available.
  - In Issues, an issues CSV with one row per (issue, URL): `issue_id, type, priority, category, issue, url, detail`.
- `E` (shift) opens a small export menu:
  - full pages CSV/JSON (today's export);
  - all issues CSV;
  - broken links CSV (`source, target, anchor, status`);
  - redirect chains CSV (`start, hops, final, final_status, loop, temporary`);
  - **issues summary Markdown**: a table of issue, type, priority and count, grouped by category, with each issue's description.
- The CSV columns gain the new fields: canonical (already present; verify), `h1_2`, `h2`, the counts, `link_score`, and `issues` (issue ids joined with `;`).
- Files are written where today's export writes them (`process.cwd()`; app.tsx passes no `outDir`), with today's naming scheme plus a suffix (`-issues.csv`, `-broken-links.csv`, `-redirects.csv`, `-issues.md`). They keep the `escape_formulas` CSV protection.

## Left to the builder

- The exact issue catalogue: ids, wording, type and priority per issue, within the categories above.
- The Arial width table values (they can be generated once, from a font metrics source, and committed as data).
- How the analysis batches its work to keep the TUI responsive. Follow `inlink-counts.ts` and `redirect-chains.ts`.
- The task order. Suggested: migration and extractors → registry and page checks → analysis checks → TUI views, filters and sort → exports → docs and roadmap.

## Docs

Update the README (the Issues view, keys, exports, the issue list or a pointer to it) and strike F6–F17 in the roadmap. F6's overrides and F17's filename patterns are marked as partly done and point to F33.
