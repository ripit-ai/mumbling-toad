# Social tags, uncrawlable links and auto throttle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** F28, F29, F30 as specified.
**Architecture:** two extractors writing JSON columns (migration 10) with page-scope issues; a pure `Throttle`
class the engine feeds with response outcomes and reads for delay and pool concurrency.
**Tech Stack:** TypeScript, cheerio, crawlee 4, node:sqlite, Ink, vitest.
**Spec:** docs/superpowers/specs/2026-12-18-social-uncrawlable-throttle-design.md

## Global Constraints
- Copy, thresholds and limits exactly as the spec gives them.
- Sessions from before migration 10 read null and report nothing.
- Tests: the VM runner; no crawls of real sites.

## Review Focus
1. A page with thousands of `onclick` elements: extraction stays linear and bounded.
2. A 429 storm from 10 parallel requests: one slowdown step, not ten; concurrency never below 1.
3. Throttle with a runtime change of Concurrency Limit or Request Delay on resume: base values follow the options.
4. `og:url` relative, protocol-relative, or with a fragment; canonical missing.
5. Auto throttle off: behaviour identical to before (no log lines, no stats field).

### Task 1: Social tags (F28)
Files: `src/crawler/extractors/social.ts`, extractors index, types (`SocialTags`, AuditFields `social`),
schema migration 10 (`social_json`, `uncrawlable_json`), pages.ts, `src/analysis/issues/social.ts`, registry +
category, page-detail, README. Tests: extractor tests (resolution, first value, cap), page checks (each issue,
non-indexable skipped, mismatch with/without canonical, invalid card), db v9→10, page-detail.
Commit: `feat: social meta tag checks`.

### Task 2: Uncrawlable links (F29)
Files: `src/crawler/extractors/uncrawlable.ts`, types (`UncrawlableLinks`, AuditFields `uncrawlableLinks`),
pages.ts, `links.ts` issue, page-detail, README. Tests: named anchor ignored, `a` without href counted,
javascript: counted, onclick navigation counted, plain onclick ignored, sample cap and length, issue detail.
Commit: `feat: uncrawlable link checks`.

### Task 3: Auto throttle (F30)
Files: `src/crawler/throttle.ts` (`Throttle` with `record(signal, now)`, `state`, `throttled`), CrawlOptions
`autoThrottle`, constants, config, options UI (Crawl section), engine (pre-navigation delay, pool
concurrency, errorHandler signals, stats `throttle`, log lines), sidebar line, headless progress suffix, README.
Tests: throttle unit tests (halving, floor 1, delay bounds, 2 s debounce, recovery steps, end of throttling,
base change), engine test against a fixture site that answers 429 then 200 (stats show throttle, log line),
sidebar, progress line, config/options tests. Commit: `feat(crawler): auto throttle`.
