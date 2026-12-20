# Page Size and Response Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record TTFB and HTML size for every page, make `responseTimeMs` exclude parsing, and flag slow and heavy pages.

**Architecture:** `ManualRedirectHttpClient` measures each fetch and exposes it through `fetchMetrics(response)`. The engine copies the values onto the page row, two new nullable columns store them, and two page-scope checks read them.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), crawlee 4, `node:sqlite`, Ink, vitest.

**Spec:** [docs/superpowers/specs/2026-12-19-page-size-response-time-design.md](../specs/2026-12-19-page-size-response-time-design.md)

## Global Constraints

- No new dependencies.
- Migrations are append-only: add version 12, never edit an earlier entry.
- Field names: `ttfbMs`, `htmlBytes` (both `number | null`). Columns: `ttfb_ms`, `html_bytes`.
- Thresholds: `slowTtfbMs: 1000`, `htmlMaxBytes: 2 * 1024 * 1024`. A value equal to the threshold is not a hit.
- Issue ids: `performance-slow-response`, `performance-large-html`. Both `warning`, `medium`, scope `page`.
- Run vitest as `node_modules/.bin/vitest` (`npx` isn't on PATH). For the full suite, run three shards at once:
  `for i in 1 2 3; do node_modules/.bin/vitest run --shard=$i/3 --maxWorkers=8 & done; wait`
- No test may fail. Never assert an absolute upper limit on a measured time: it breaks on a busy machine.

## Baseline

The full test suite, `tsc --noEmit` and `pnpm lint` all pass.

## Review Focus

1. A gzipped page: the size is the uncompressed byte count, not `Content-Length`. (Task 1)
2. A non-ASCII page: the size counts bytes, not characters. (Task 1)
3. An HTML response without a body (204): no crash, size 0. (Task 1)
4. A body that stalls or is cancelled: the download still stops; counting must not keep it alive. (Task 1)
5. A session from before migration 12, opened or compared: blank values, no issues, nothing "new". (Tasks 2, 3)

---

### Task 1: Measure the fetch in the HTTP client

**Files:**
- Modify: `src/crawler/http-client.ts` (`sendRequest`)
- Test: `src/crawler/http-client.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FetchMetrics {
      /** Request sent to response headers, in ms. */
      ttfbMs: number;
      /** Request sent to the end of the body; equals ttfbMs until (or unless) a body is read to its end. */
      totalMs: number;
      /** Uncompressed bytes of HTML read so far; null when the body was skipped (shimmed). */
      htmlBytes: number | null;
  }
  export function fetchMetrics(response: Response): FetchMetrics | undefined;
  ```

- [ ] **Step 1: Write the failing tests** in a new `describe('fetchMetrics')`, using `startFixtureSite` and `new ManualRedirectHttpClient()`:

  - `counts uncompressed bytes of a gzipped, non-ASCII body`: body `gzipSync(html)` with `content-encoding: gzip`, where `html` contains `'é'.repeat(50_000)`. After `await res.text()`: `htmlBytes === Buffer.byteLength(html)`, and the text equals `html`.
  - `times the headers, then the end of the body`: a raw `createServer` that sends headers after 100 ms and ends the body 200 ms later. `ttfbMs` ≥ 90 and `totalMs - ttfbMs` ≥ 150 after reading.
  - `has no size for a shimmed response`: a 301 and an `application/pdf` each give `htmlBytes === null` and `totalMs === ttfbMs`.
  - `handles an HTML response without a body`: status 204, `text/html`. Status stays 204, `htmlBytes === 0`.
  - `measures a response without a content type`: header `'content-type': null`, body `'<p>x</p>'` gives `htmlBytes === 8`.
  - `cancelling the body stops the download`: route with `neverEnd: true`; after `res.body!.cancel()`, `site.requests[0].writableFinished` becomes `false` (poll with `vi.waitFor`).
  - `builds the client before the clock starts, once per session`: an `ImpitHttpClient` subclass whose `sendRequest` records calls and takes 200 ms when its signal is already aborted. Two concurrent requests and a later one, all on one session, make exactly one aborted call, before any real one. The server sees three requests, and the first `ttfbMs` ≤ its elapsed time − 200 (plus 5 ms of timer slack).
  - `never sends the warm-up through another client`: a plain `{ sendRequest }` client gets exactly one call per request.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/crawler/http-client.test.ts`. Expected: FAIL, `fetchMetrics` is not exported.

- [ ] **Step 3: Implement.** Use `performance.now()` around `this.inner.sendRequest`, rounding to whole ms. Pipe an HTML body through a `TransformStream` that adds `chunk.byteLength` to `htmlBytes` and sets `totalMs` in `flush`. Return a `ResponseWithUrl` with the original status, statusText, headers and url, and store the metrics in a module-level `WeakMap<Response, FetchMetrics>` keyed by the returned object. Register shimmed responses too. Leave robots.txt fetches unmeasured. Before timing a session's first request, if `inner instanceof ImpitHttpClient`, await one `inner.sendRequest` with the same options and `signal: AbortSignal.abort()`, ignoring its rejection; keep the promise per session so concurrent requests share it.

- [ ] **Step 4: Run** the same command. Expected: PASS, including the existing client tests.

- [ ] **Step 5: Commit** `feat: measure TTFB, download time and HTML size in the HTTP client`

### Task 2: Store the values on page rows

**Files:**
- Modify: `src/crawler/types.ts` (`PageData`), `src/storage/schema.ts`, `src/storage/pages.ts` (`SELECT`, `toPage`, `UPSERT_SQL`, `upsertPage`), `src/crawler/engine.ts` (`RowBase`, both `responseTimeMs` measurements, the failed-request, robots-blocked and other rows that set `responseTimeMs: 0`), `src/test-support/pages.ts`
- Test: `src/storage/db.test.ts`, `src/storage/pages.test.ts`, `src/crawler/engine.audit.test.ts`

**Interfaces:**
- Consumes: `fetchMetrics(response)` from Task 1.
- Produces: `PageData.ttfbMs: number | null` and `PageData.htmlBytes: number | null` (so also on `NewPage`); `makeNewPage` defaults both to `null`.

- [ ] **Step 1: Write the failing tests**
  - `pages.test.ts`: a page upserted with `{ ttfbMs: 120, htmlBytes: 4096 }` reads back with both; re-upserting with `null` clears both.
  - `db.test.ts`, following the existing upgrade tests: a version 11 database with one page row opens, and that page has `ttfbMs === null` and `htmlBytes === null`.
  - `engine.audit.test.ts`: crawl `/` (HTML, `delayMs: 150`, linking to the others), `/r` (301), `/doc.pdf` and `/missing` (404 HTML). `/` has `htmlBytes === Buffer.byteLength(body)`, `ttfbMs` ≥ 140 and `responseTimeMs` ≥ `ttfbMs`. `/r` and `/doc.pdf` have a numeric `ttfbMs` and `htmlBytes === null`. `/missing` has a numeric `htmlBytes`.
  - `engine.audit.test.ts`, with the file's fake renderer returning longer HTML: `htmlBytes` is the fetched size, not the rendered one.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/storage/db.test.ts src/storage/pages.test.ts src/crawler/engine.audit.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Migration 12 adds `ttfb_ms INTEGER` and `html_bytes INTEGER` to `pages`. In the engine, `responseTimeMs` becomes `metrics.totalMs` for pages and images, falling back to the current `startTime` calculation when there are no metrics. Rows without a response get `null` for both new fields.

- [ ] **Step 4: Run** the same command, then `node_modules/.bin/tsc --noEmit`. Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat: store TTFB and HTML size, and stop response time before parsing`

### Task 3: Performance issues

**Files:**
- Create: `src/analysis/issues/performance.ts`
- Modify: `src/analysis/issues/types.ts` (`IssueCategory`, `CheckPage`), `src/analysis/issues/registry.ts`, `src/analysis/issues/thresholds.ts`, `src/storage/compare.ts` (`GUARDS`), `src/utils.ts` and `src/components/images-view-model.ts` (move `formatSize` to utils; re-export it from the view model)
- Test: `src/analysis/issues/page-checks.test.ts`, `src/storage/compare.test.ts`

**Interfaces:**
- Consumes: `ttfbMs`, `htmlBytes` from Task 2.
- Produces: `PERFORMANCE_ISSUES: IssueDef[]`; category `performance` labelled `Performance`; `formatSize(bytes: number | null): string` exported from `src/utils.ts`.

- [ ] **Step 1: Write the failing tests** as rows for the existing `it.each<Row>` pattern:

  ```ts
  const MB = 1024 * 1024;
  ['performance-slow-response', { ttfbMs: 1001 }, '1001 ms'],
  ['performance-slow-response', { ttfbMs: 1000 }, false],
  ['performance-slow-response', { ttfbMs: null }, false],
  ['performance-slow-response', { ttfbMs: 2000, statusCode: 301, fetchStatus: 'redirect' }, '2000 ms'],
  ['performance-slow-response', { ttfbMs: 2000, statusCode: 503, fetchStatus: 'http-error' }, false],
  ['performance-large-html', { htmlBytes: 3.5 * MB }, '3.5 MB'],
  ['performance-large-html', { htmlBytes: 2 * MB }, false],
  ['performance-large-html', { htmlBytes: null }, false],
  ['performance-large-html', { htmlBytes: 3 * MB, statusCode: 404, fetchStatus: 'http-error' }, false],
  ['performance-large-html', { htmlBytes: 3 * MB, fetchStatus: 'render-error' }, '3.0 MB'],
  ```

  In `compare.test.ts`, following the hreflang guard test: with `ttfbMs: null, htmlBytes: null` on the baseline page and `ttfbMs: 2000, htmlBytes: 3 * MB` on the current one, neither id is in `new-issues`. With `ttfbMs: 10, htmlBytes: 10` on the baseline, both are.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/analysis src/storage/compare.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement**, judging by `statusCode` (200–399 for slow, 200–299 for large), not `isHtmlOk`. Guard each id on its own column. Copy:
  - **Slow server response.** "The server took over 1 second to start answering. Slow responses hold up visitors and can reduce how much search engines crawl." Fix: "Cache the page, speed up its database queries or backend calls, or serve it from a CDN. Re-crawl to confirm: one slow answer can be a passing load spike."
  - **Large HTML.** "The HTML is over 2 MB uncompressed. Googlebot reads only the first 2 MB, so content and links past that are ignored." Fix: "Move inline scripts, styles, data and base64 images into separate files, and paginate long lists."

- [ ] **Step 4: Run** the same command plus `src/components/images-view-model.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: flag slow server responses and large HTML`

### Task 4: Show and export the values

**Files:**
- Modify: `src/constants.ts` (`COLUMN_DEFINITIONS`), `src/storage/page-query.ts` (`SortKey`, `SORT_SQL`), `src/components/table-window.ts` (`formatCellText`), `src/components/page-detail.tsx`, `src/export/csv.ts`, `README.md`, `docs/screaming-frog-feature-roadmap.md`
- Test: `src/constants.test.ts`, `src/components/table-window.test.ts`, `src/components/page-detail.test.ts`, `src/export/csv.test.ts`, `src/export/index.test.ts`, `src/storage/pages.test.ts`

**Interfaces:**
- Consumes: `ttfbMs`, `htmlBytes` (Task 2); `formatSize` from `src/utils.ts` (Task 3).

- [ ] **Step 1: Write the failing tests**
  - `constants.test.ts`: 16 columns, the last being `{ key: 'htmlBytes', label: 'HTML Size', minWidth: 11, priority: 16 }`; update the count, priority list, key list and the "Sitemap last" test.
  - `table-window.test.ts`: `formatCellText(makePage(u, { htmlBytes: 2048 }), 'htmlBytes', 11) === '2.0 KB'`; `null` gives `''`.
  - `pages.test.ts`: `window` sorted by `htmlBytes` descending returns the largest page first.
  - `page-detail.test.ts`: lines `Time to First Byte` = `120ms` and `HTML Size` = `4.0 KB`, after `Response Time`; both `—` when null.
  - `csv.test.ts`: `ttfbMs` and `htmlBytes` columns just before `issues`, raw numbers, empty when null.
  - `index.test.ts`: the JSON export's page has both fields.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/constants.test.ts src/components src/export src/storage/pages.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Update the docs.**
  - README: the table's column list; the CSV column list; a `Performance | 2` row in the issues table; the thresholds list; the rendering section, stating that TTFB, response time and HTML size come from the HTTP fetch and aren't page-load figures; and that response time now ends with the download.
  - Roadmap: cross out F31 in the table, its heading and the Phase 1 list, and replace its stale sentences about the request delay with what was built.

- [ ] **Step 5: Run everything**: the three shards from Global Constraints, `node_modules/.bin/tsc --noEmit` and `node_modules/.bin/eslint src`, concurrently. Expected: every test passes, with no type or lint errors.

- [ ] **Step 6: Try it.** Crawl a local fixture with one 1.5 s route and one 3 MB page, headless, exporting `pages,issues`. Both issues are reported on the right URLs and the CSV has the values.

- [ ] **Step 7: Commit** `feat: show and export TTFB and HTML size`
