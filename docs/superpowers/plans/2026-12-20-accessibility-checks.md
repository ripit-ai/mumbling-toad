# F36 accessibility checks: implementation plan

> Execute with superpowers:executing-plans (native). Spec: `docs/superpowers/specs/2026-12-20-accessibility-checks-design.md`

**Goal:** axe-core results and a static subset as ordinary issues, page detail lines and an export.

## Global constraints

- axe-core loads only when a crawl has `accessibility` and `renderJs` on. Node 26, ESM, no new runtime dependency besides `axe-core` (exact version).
- Crawled text is sanitized wherever it is shown, and formula-escaped in CSV (`writeCsv` does it).
- An axe failure never costs a page its row.

## Review focus

1. A page whose scripts loop, or a huge DOM: the page is recorded with the static result inside the time limit, and the crawl goes on.
2. A page that overrides `window.axe`, `define`, `Array.prototype` or `JSON`, or has a strict CSP: axe still runs and the page never sees it.
3. Two crawls compared where only one used axe: no flood of new or fixed issues.
4. An icon link (`<a><svg/></a>`, `<a><img alt=""></a>`) is flagged; one with any name isn't.
5. A session from an older version opens, and shows no accessibility section.

## Task 1: rule table, static checks, storage

Files: `src/analysis/issues/{accessibility.ts,axe-rules.json,accessibility.test.ts}`, `types.ts`, `registry.ts`; `src/crawler/types.ts` (`AccessibilityResult`, `AccessibilityViolation`, `AuditFields.accessibility`); `src/crawler/extractors/{accessibility.ts,accessibility.test.ts,index.ts}`; `src/storage/{schema,pages,compare}.ts`; `src/components/page-detail.tsx`.

Produces: `AXE_RULES: readonly { id; impact; help; description; wcag: string | null; helpUrl }[]`, `STATIC_RULES: readonly string[]`, `ACCESSIBILITY_ISSUES: IssueDef[]`, migration 13 `accessibility_json`.

- [ ] Tests first: table equals installed axe-core; issue type and priority mapping; check hits only for its rule and only on 2xx HTML; static extractor per rule (named and unnamed variants, hidden elements, sample cap); round trip through storage; migration from 12; compare guards (four combinations); detail lines.
- [ ] Implement; targeted tests; commit `feat: find accessibility problems in a page's HTML`.

## Task 2: run axe in rendered pages

Files: `src/crawler/{axe.ts,renderer.ts,engine.ts}`, `constants.ts`, `config/parse.ts`, `components/{options-mode,options}.ts(x)`, tests `renderer.axe.test.ts`, `engine.accessibility.test.ts`.

Consumes: Task 1 types. Produces: `runAxe(context, page, budgetMs): Promise<AccessibilityResult>`, `RendererOptions.accessibility`, `RenderResult.accessibility: AccessibilityResult | null` and `accessibilityError: string | null`, `CrawlOptions.accessibility: boolean`.

- [ ] Tests first: violations from a rendered page including contrast; hostile page (overrides, strict CSP, AMD `define`); looping page falls back inside the limit; engine stores the axe result, falls back with a warning, warns when rendering is off; option parsed and locked.
- [ ] Implement; targeted tests; commit `feat: check accessibility with axe-core in rendered pages`.

## Task 3: export and docs

Files: `src/export/{index,reports}.ts`, export menu, `build.test.ts`, README, roadmap.

- [ ] Test first: CSV rows and columns, menu choice, `--export accessibility` from the built CLI with rendering.
- [ ] Implement; docs; full suite; commit `feat: export accessibility problems`.
