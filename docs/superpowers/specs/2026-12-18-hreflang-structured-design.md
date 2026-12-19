# Hreflang checks and structured data (design)

Roadmap items F26 and F27 phase 1, on `feat/tier2-hreflang-structured` (stacked on
`feat/tier2-social-links-throttle`). The user asked to go ahead without approvals.

## Intent

- **F26:** international sites get hreflang wrong often and invisibly: missing return links, bad codes,
  alternates that redirect or are noindex. Find those.
- **F27 (phase 1):** show which structured data each page carries and catch JSON-LD that doesn't parse, the
  common breakage after a template change. Full Schema.org / rich-result validation is a non-goal (link out to
  Google's Rich Results Test instead).

## Goals

### F26 Hreflang
- Read `link[rel~=alternate][hreflang][href]` from the HTML and `rel="alternate"; hreflang="…"` entries of the
  HTTP `Link` header. Each becomes an edge in `links` of type `hreflang`: target URL (resolved, canonical,
  http(s) only), `anchor` = the code as written (trimmed, at most 35 characters), `rel` = `html` or `header`.
  At most 500 entries per page.
- Internal, in-scope hreflang targets are queued like canonical targets (spider mode only).
- Codes: `x-default`, or an ISO 639-1 language (two letters), optionally followed by `-` and an ISO 3166-1
  alpha-2 region; case-insensitive. Script subtags (`zh-Hant`, `zh-Hant-TW`) are accepted when the language
  and region parts are valid and the script is 4 letters.
- New issue category **Hreflang** (`hreflang`). Page scope (from the page's own entries; HTML 2xx pages with
  at least one entry):
  - `hreflang-invalid-code` (issue, high): detail the bad codes, comma-separated (at most 5).
  - `hreflang-missing-self` (warning, medium): no entry points to the page itself.
  - `hreflang-missing-x-default` (opportunity, low).
  - `hreflang-multiple-urls` (warning, medium): one code lists different URLs. Detail the codes.
- Analysis scope (needs the targets crawled):
  - `hreflang-target-not-ok` (issue, high): a target was crawled and isn't a 2xx HTML page (redirect, 4xx,
    5xx, no response). Detail `N alternates`.
  - `hreflang-missing-return` (issue, high): a target is a crawled 2xx page with hreflang entries of its own
    (or none) and none points back to this page. Detail `N alternates`.
  - `hreflang-target-noindex` (warning, medium): a target is crawled 2xx but not indexable.
  - `hreflang-target-canonicalised` (warning, medium): a target canonicalises to another URL.
  - Self-references are never targets for these four. Targets not crawled (external, out of scope, Max Pages)
    are not judged.
  - List mode skips the analysis ones (no targets queued).
- The page detail's Outlinks already lists edges; hreflang edges show type `hreflang` and the code as anchor.

### F27 Structured data (phase 1)
- An extractor reads every `script[type="application/ld+json"]` (type compared case-insensitively, parameters
  ignored) and every `[itemscope][itemtype]` (Microdata). Stored as `structured_json` (migration 11):
  `{ types: string[], jsonLdBlocks: number, errors: string[], microdata: number }`.
  - `types`: unique `@type` values from JSON-LD (top level, arrays of objects, `@graph` members; string or
    array `@type`) and the last path segment of Microdata `itemtype` URLs, in first-seen order, at most 50,
    each at most 100 characters.
  - `errors`: per failing block `block N: <JSON.parse message>` (at most 5, each at most 200 characters); a
    block that parses but has no `@type` anywhere is `block N: no @type`.
  - Blocks larger than 1 MB are counted and reported as `block N: over 1 MB` without parsing.
- New issue category **Structured data** (`structured`), page scope, HTML 2xx pages:
  - `structured-parse-error` (issue, medium): a JSON-LD block doesn't parse. Detail the first error.
  - `structured-missing-type` (warning, low): a block parses but has no `@type`.
  - `structured-none` (opportunity, low): an indexable page with no JSON-LD and no Microdata.
- The page detail lists **Structured Data**: the types (or `(none)`), and the errors.
- Pages CSV/JSON: the JSON export carries `structured` and `social` like other fields; the CSV gains a
  `schema_types` column (types joined with `, `).

## Non-goals
- Hreflang from XML sitemaps (`xhtml:link`); later.
- Schema.org / Google rich-result validation; RDFa.
- Hreflang language-vs-content mismatch detection.

## Approaches
- Hreflang as `links` edges (picked) vs a new table vs JSON per page: edges reuse the existing indexes,
  the Outlinks/Inlinks views and SQL joins for return links; JSON per page would need every page's entries in
  memory for reciprocity.
