# Compare crawls (F21), duplicate and thin content (F22), custom search and extraction (F24)

Roadmap entries F21, F22 and F24 in `docs/screaming-frog-feature-roadmap.md`. All three go on branch `feat/tier2-list-headless` (PR #6). The user asked for them without further approvals, so every choice below that the roadmap leaves open is mine. They are marked *(my call)*.

## Intent

- **F22:** find pages whose content is the same as, or nearly the same as, other pages, and pages with too little real content. These are the usual findings on e-commerce and templated sites.
- **F24:** let the user ask questions the tool didn't anticipate, such as "which pages lack the GTM snippet?" or "list every SKU". Custom search counts matches of text or a regex in each page's HTML. Custom extraction pulls values out with a CSS selector or a regex.
- **F21:** compare a crawl with an earlier one: URLs added, removed and changed, and issues that appeared or were fixed. This supports before/after checks around a migration or a release. In headless mode, `--compare-with previous --fail-on-new high` turns a scheduled crawl into a regression test, for example failing the job on new 404s.

## Non-goals

- XPath extraction (the roadmap defers it).
- Semantic or embedding similarity (F41).
- Comparing crawls in different database files.
- Restricting duplicate detection to a user CSS selector. A fixed content area is used instead *(my call)*.
- A per-page "duplicate of" list in the detail view.

## F22: duplicate and thin content

### At crawl time
Every page fetched as HTML gets three new stored values, computed from its **content text**:
- The content text is the body text with `nav`, `footer`, `script`, `style`, `noscript`, `template` and `svg` elements removed, lowercased, with whitespace collapsed.
- Like Screaming Frog, nav and footer are excluded by default; header and aside are kept *(my call)*.
- Rendered pages use the rendered DOM.

The stored values:
- `content_hash`: MD5 (hex) of the content text. Null when the content text is empty.
- `content_minhash`: a 64-value MinHash signature of the content text's 3-word shingles, stored as a 256-byte BLOB (64 little-endian uint32 values).
  - The signature uses 64 seeded 32-bit hash functions over each shingle's 32-bit FNV-1a hash: `h_i(x) = (a_i·x + b_i) mod p`, with p = 4294967311 and the (a_i, b_i) pairs fixed in code.
  - A page with fewer than 3 words gets null.
- `lorem_ipsum`: 1 when the content text contains `lorem ipsum`, else 0.

Migration 8 adds the three columns to `pages`. `PageData` gains `contentHash: string | null`, `contentMinhash: Uint8Array | null` and `loremIpsum: boolean | null`. Rows from older databases read null.

### Issues (new category `content`)

| id | type | priority | scope | hit |
|---|---|---|---|---|
| `content-exact-duplicate` | issue | medium | analysis | an indexable `ok` page whose `content_hash` is shared by at least one other indexable `ok` page. Detail `N pages` (the group size) |
| `content-near-duplicate` | warning | medium | analysis | an indexable `ok` page whose estimated similarity to another indexable `ok` page with a different hash is ≥ 90%. Detail `similar to N pages (up to 97%)` |
| `content-low` | opportunity | medium | page | an indexable `ok` page with `wordCount` < 200. Detail `142 words` |
| `content-lorem-ipsum` | issue | medium | page | an `ok` page with `loremIpsum` true |
| `content-soft-404` | warning | high | page | an `ok` 2xx page whose title or H1 matches `/\b(404\|not found\|page (cannot\|can't\|could not) be found\|no longer (available\|exists)\|does ?n[o']t exist)\b/i`. Detail: which field matched |

- Thresholds go into `THRESHOLDS`: `lowContentWords: 200` and `nearDuplicateSimilarity: 0.9`.
- `content-low` uses the existing `wordCount`, which counts words in the whole body *(my call)*. That keeps the Word Count column and the issue consistent.
- **Near duplicates** are found in the analysis phase with LSH: 8 bands of 8 rows.
  - All candidate signatures are read into one `Uint32Array`.
  - For each band, the 8 values are hashed to a 32-bit key, and positions are sorted by key with typed arrays (no `Map` of a million entries).
  - Within a run of equal keys, each member is compared with at most the first 50 members of the run *(my call: this bounds huge buckets)*.
  - Pairs with the same `content_hash` are exact duplicates, not near ones, and are skipped.
  - Pairs whose signature agreement is ≥ the threshold are joined with union-find.
  - Each member of a near-duplicate cluster gets one hit: N is its cluster size minus 1, and "up to" is its best similarity, as a whole percent.
- Exact duplicates are grouped with SQL `GROUP BY content_hash`.
- List mode keeps all five issues.

## F24: custom search and extraction

### Rules
Rules are lines of text, stored in two new crawl options *(my call: this reuses the pattern list editor and keeps `--config` simple)*:
- `customSearch: string[]` and `customExtraction: string[]`, default `[]`, at most 20 of each.
- Both are scope options: fixed once the crawl starts, like include/exclude.

```
Search:      <Name>: contains <text>          case-insensitive text
             <Name>: contains /<regex>/<flags>
             <Name>: !contains <text or /regex/>    ("does not contain")
Extraction:  <Name>: text <css selector>       trimmed text of each match
             <Name>: html <css selector>       inner HTML of each match
             <Name>: attr <css selector> @<attribute>
             <Name>: count <css selector>      number of matches
             <Name>: regex /<regex>/<flags>    first capture group of each match (whole match without a group)
```

- A name is 1–30 characters: letters, digits, spaces, `-` and `_`. Names are unique across both lists, case-insensitive.
- Regex flags are limited to `i`, `m`, `s` and `u`; `g` is always added.
- A CSS selector is checked by running it on an empty document.
- `parseSearchRule(line)` and `parseExtractionRule(line)` return the rule, or an error string naming the problem. The options screen and `--config` both use them.

### At crawl time
- Every HTML page fetched `ok` or as an HTTP error (whatever cheerio parsed, rendered DOM included) runs the rules.
- Search runs on the HTML the page was parsed from: the raw body, or the rendered HTML. Its value is the number of matches.
- Extraction values are strings:
  - matches joined with ` | `, at most 10 matches, whitespace collapsed, at most 1,000 characters
  - `count` gives the number as a string
  - no match gives an empty string
- Values are stored in `pages.custom_json` (migration 9) as `{ "<Name>": value }`. `PageData.custom` is `Record<string, string | number> | null`, null when the session has no rules or the row is not HTML.
- A regex that throws while running records the empty value and logs one warning per rule *(my call)*.

### Where it shows
- **Custom view (`4`)**, shown when the session has rules:
  - rows: pages with `custom_json`
  - columns: URL, then one column per rule in rule order (searches first)
  - search cells show `found (3)` / `missing` for `contains`, and `ok` / `found (2)` for `!contains`
  - ←/→ scroll the rule columns, Enter opens the page detail, `e` exports
  - `F` opens a menu: one entry per rule, "pages where <Name> hits" (a search rule's condition is true, or an extraction value is non-empty), plus "All"
  - without rules the view says how to add them
- **Page detail:** a "Custom" block after the fields, listing name and value.
- **Export:** a new export choice `custom` (CSV: URL, then one column per rule) in the `E` menu, `e` in the Custom view, and `--export custom`. The pages CSV is unchanged *(my call)*.
- **Options screen:** two list fields, "Custom search" and "Custom extraction". They use the pattern list editor with a `validate` prop (the rule parsers) and a hint line with the syntax.
- **`--config`:** `customSearch` and `customExtraction` are lists of strings, each validated by its parser.

## F21: compare crawls

### What is compared
Two sessions in the same database are compared: the **current** one (the one being viewed or just crawled) and a **baseline**. URLs are matched by their text (`urls.url`).

- **added:** a page row in the current session only.
- **removed:** a page row in the baseline only.
- **changed:** in both, with a difference in any of status code, fetch status, indexability, title, meta description, H1, canonical, redirect target, or word count by more than 10% and at least 20 words *(my call)*. Each changed row lists its changed fields, for example `status 200→404 · title · words 812→310`.
- **new issue / fixed issue:** a `(URL, issue id)` pair present now and not in the baseline, or the reverse. Issue rows from either side count, including on added and removed URLs.
- The comparison is computed with SQL when asked (count queries and windowed row queries). Nothing is stored.
- `compareSessions(store, currentId, baselineId)` returns a `CompareSummary`:
  - `{ added, removed, changed, newIssues, fixedIssues }` counts
  - `newIssuesByPriority` for type `issue`
- `compareRows(store, currentId, baselineId, kind, offset, limit)` returns rows for one kind.
- **"previous":** `previousSession(store, id)` returns the latest session with a lower id, not running, and the same mode and the same start URL (spider) or list source (list). It returns null when there is none.

### TUI
- `C`, in a session view, opens a menu of up to 15 other sessions, newest first, with the "previous" one first and marked. Each entry reads `#12 · 2026-12-10 14:02 · 812 pages · finished`.
- Choosing one opens the **Compare view (`5`)**:
  - Header: `Compared with #12: +34 added · −5 removed · 120 changed · issues +40 new / −12 fixed`.
  - `F` chooses the kind: Changes (added, removed and changed together; the default), Added, Removed, Changed, New issues, Fixed issues.
  - Change rows have the columns URL, Change and Details. Issue rows have URL, Issue (title) and Priority.
  - Enter opens the page detail when the URL has a current row.
  - `e` exports the comparison.
- `5` without a baseline opens the `C` menu. The baseline is forgotten when the user goes back to the prompt.
- The comparison is re-read on the refresh version, so it updates while crawling.

### Headless
- **`--compare-with <id|previous>`** (headless only):
  - After the summary (crawl, resume or `--open`), prints `Compared with session 12: 34 added · 5 removed · 120 changed · 40 new issues · 12 fixed`.
  - `previous` with no match prints `No earlier session to compare with` on stderr and carries on *(my call)*.
  - An unknown id is a usage error checked before the crawl.
- **`--fail-on-new <high|medium|low>`** (needs `--compare-with`): exit 2 when the comparison has new type-`issue` rows at that priority or above. With `--fail-on`, exit 2 when either matches.
- **`--export compare`** (needs `--compare-with`) writes `<name>-compare.csv`. Its columns are kind, URL, details, issue id, issue title, priority: every change row, then every issue row.
- Interrupted runs compare nothing.

## Constraints
- Node 26, TypeScript, `node:sqlite`, Ink 6, crawlee 4, vitest, pnpm. No new npm dependencies *(my call: MinHash and FNV are a few lines each)*.
- Analyses must stay batched or typed-array based. There was an out-of-memory crash before, so no per-page JS objects for a whole session in the near-duplicate pass.
- Old databases migrate in place. Sessions crawled before this get no content or custom values, and their comparisons still work.

## Approaches considered
- **Custom rules as structured objects** (`{name, type, selector, …}` as in the roadmap) versus **one line per rule**. Structured objects would need a new form editor in the TUI. Lines reuse the list editor, read well in a JSON config, and are validated by one parser. **Chose lines.**
- **Custom values as JSON on `pages`** versus **a `custom_values` table**. JSON is one column, read with the row, and filterable with `json_extract`. A table only pays off for SQL sorting over many rules. **Chose JSON.**
- **Comparison stored** versus **computed on demand**. A stored diff would go stale as either session changes (resume, re-analysis). SQL joins on the indexed `urls(session_id, url)` are fast enough at 100k pages. **Chose on demand.**
- **Near duplicates with a `Map` of band keys** versus **sorted typed arrays**. A map at a million pages is the kind of heap growth that crashed before. **Chose typed arrays.**

## Left to the builder
Column widths, colours, exact menu and footer wording beyond what's given here, test fixture shapes, and the README layout.
