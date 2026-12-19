# Hreflang checks and structured data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** F26 and F27 phase 1 as specified.
**Architecture:** an hreflang extractor writes the page's entries (`hreflang_json`, for page checks) and the
engine adds them as `hreflang` edges (for the cross-page analysis, SQL joins on `links`); a structured data
extractor writes `structured_json`. Migration 11 adds both columns.
**Tech Stack:** TypeScript, cheerio, crawlee 4, node:sqlite, Ink, vitest.
**Spec:** docs/superpowers/specs/2026-12-18-hreflang-structured-design.md

## Global Constraints
- Copy, limits and issue ids exactly as the spec gives them.
- Sessions from before migration 11 read null and report nothing; hreflang edges don't affect inlink counts,
  link score, orphan or broken-link checks (those filter `type = 'hyperlink'`).
- Tests: the VM runner; no crawls of real sites.

## Review Focus
1. A page with 500+ hreflang entries, and a site where every page lists every other (100 languages × 1,000
   pages): the return-link SQL stays index-backed and the edge count bounded.
2. A JSON-LD block of several MB, deeply nested JSON, or `@graph` cycles via `@id`: extraction stays bounded.
3. Hreflang targets that redirect to the page itself, or differ only by trailing slash or case.
4. A list crawl, and a session from before migration 11: no hreflang analysis issues, nothing throws.
5. Hreflang codes with odd case/underscores (`en_GB`, `EN-gb`), and `x-default` pointing to the page itself.

### Task 1: Hreflang extraction and page checks
Files: `src/crawler/extractors/hreflang.ts` (`extractHreflang`, `parseLinkHeaderEntries`, `validHreflangCode`),
`src/crawler/iso-codes.ts`, types (`HreflangEntry`, AuditFields `hreflang`), migration 11 (`hreflang_json`,
`structured_json`), pages.ts, LinkType `hreflang`, engine (edges + queue internal targets), issues
`src/analysis/issues/hreflang.ts` (page scope), registry + category, README. Tests: extractor (HTML, header,
resolution, cap, code trimming), code validation table, page checks, engine edge + queue test, db v10→11.
Commit: `feat: hreflang extraction and page checks`.

### Task 2: Hreflang analysis
Files: `src/analysis/issues/hreflang-hits.ts` (`hreflangHits`), issue-analysis producers and list-mode skip
set, README. Tests: target not ok (redirect, 404, no response), missing return, noindex target,
canonicalised target, self-reference ignored, uncrawled targets ignored, list mode skips.
Commit: `feat: hreflang return link and target checks`.

### Task 3: Structured data (phase 1)
Files: `src/crawler/extractors/structured.ts`, types (`StructuredData`, AuditFields `structured`), pages.ts,
`src/analysis/issues/structured.ts`, registry + category, page detail, CSV `schema_types`, README. Tests:
types from top level/arrays/@graph/string-or-array @type, Microdata itemtype, parse errors, no @type, 1 MB cap,
type caps, issues, page detail, CSV column.
Commit: `feat: structured data extraction and checks`.
