# Respect Meta Robots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A "Respect meta robots" setting (default on) that stops the crawler queueing links from nofollow pages and nofollow/sponsored/ugc links.

**Architecture:** A pure directive parser shared by indexability and the engine's queueing step; the directives extractor learns the robots token so UA-specific meta tags count.

**Tech Stack:** TypeScript, cheerio, crawlee 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-meta-robots-design.md`

## Global Constraints

- `respectMetaRobots` default `true`; Requests section directly after "Respect robots.txt"; label "Respect meta robots"; locked once a crawl starts.
- Directives: `nofollow`/`none` → nofollow; `noindex`/`none` → noindex. Meta names `robots` or the robots token; X-Robots-Tag un-prefixed or prefixed with our token; case-insensitive.
- Link rel `nofollow`, `sponsored` or `ugc` → not queued (still recorded).
- Redirects, meta refreshes and JavaScript redirects are followed regardless.
- tsc ≤ 3, lint ≤ 13.

## Review Focus

1. `X-Robots-Tag: googlebot: noindex, nofollow` must not affect this crawler (test in Task 1).
2. A start page with meta nofollow: crawl ends after it with a console note (test in Task 2).
3. With the option off, behaviour is exactly as before (test in Task 2).
4. Older sessions without the key read `true` (test in Task 1).
5. Rendered pages use the rendered DOM's meta (covered by the extractor running on the rendered DOM; test in Task 2 if Chromium tests are cheap to add, else noted).

---

### Task 1: Directive parser, option and indexability

**Files:** Create `src/crawler/robots-directives.ts` + test; modify `src/crawler/types.ts`, `src/constants.ts`, `src/crawler/extractors/index.ts`, `src/crawler/extractors/directives.ts`, `src/crawler/indexability.ts` (+ tests), `src/components/options-mode.ts`, `src/components/options.tsx`, `src/storage/sessions.test.ts`.

**Interfaces:** `parseRobotsDirectives(metaRobots: string, xRobotsTag: string, token: string): { noindex: boolean; nofollow: boolean }`; `ExtractContext.robotsToken?: string`; `IndexabilityInput.robotsToken: string`; `CrawlOptions.respectMetaRobots: boolean`.

- [ ] Write failing tests: parser cases from the spec; extractor stores robots + token meta joined; indexability ignores `googlebot:`-prefixed noindex and honours `mumblingtoad:`-prefixed and token meta noindex; legacy session reads `respectMetaRobots: true`; Requests section lists `userAgent, respectRobotsTxt, respectMetaRobots, robotsUserAgent`.
- [ ] Run — FAIL. Implement. Run focused + `pnpm test`, tsc, lint — PASS. Commit `feat(robots): meta robots directive parser and option`.

### Task 2: Engine queueing, docs

**Files:** Modify `src/crawler/engine.ts`, README.md, roadmap; create `src/crawler/engine.meta-robots.test.ts`.

- [ ] Write failing engine tests: meta nofollow page → links recorded, not crawled; option off → crawled; `X-Robots-Tag: nofollow` honoured; rel nofollow/sponsored/ugc not crawled, plain crawled; meta refresh on a nofollow page followed; start page nofollow → one row and a console WARNING/INFO note naming meta robots.
- [ ] Run — FAIL. Implement (filter in the html branch where `urls` is built; pass `robotsToken` into the extract context). Run — PASS; full gates. Docs: README option row + behaviour bullet; roadmap F1a row (done). Commit `feat(engine): respect meta robots and nofollow links`.
