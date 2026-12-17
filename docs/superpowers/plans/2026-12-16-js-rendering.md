# JavaScript Rendering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An optional headless-Chromium rendering step (with asset blocking, a render wait, screenshots and window sizes) behind a Browser section of a sidebar-organised Options screen, while the HTTP crawler stays the default.

**Architecture:** Fetch first, then render. Every URL is still fetched by `ManualRedirectHttpClient`. In the engine's `html` branch, with `renderJs` on, a `Renderer` (Playwright, one Chromium per crawl) opens the URL with the fetched body as the main document, waits, optionally screenshots, and returns the rendered HTML, which the existing extractors read. Failures are classified (page / crash / closed) so the engine retries, requeues or records a `render-error` row.

**Tech Stack:** Node 26, TypeScript, crawlee 4 (`CheerioCrawler`), `playwright` (new dependency, Chromium only), Ink 6, node:sqlite, vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-16-js-rendering-design.md` (approved 2026-12-16)

## Global Constraints

- The HTTP crawler stays the default: `renderJs: false`. With `renderJs` off, behaviour and every existing test are unchanged.
- Scope and patterns apply only to URLs the crawl queues and fetches. Browser asset requests go to any host. No private-network guards.
- Every browser option is locked once a crawl starts (not in `RUNTIME_FIELDS`).
- Defaults: `blockAssets: false`, `renderWaitMs: 5000`, `screenshots: 'off'`, viewport preset `medium-desktop` 1366×768.
- Presets: `large-desktop` 1920×1080, `medium-desktop` 1366×768, `small-desktop` 1024×768, `large-mobile` 414×896 (mobile), `small-mobile` 360×640 (mobile), `custom` (200–4000 px each side). Device scale factor 1 always.
- Network idle means no requests for 500 ms. Navigation timeout 30 s.
- Chromium-missing message, verbatim: `Chromium is not installed: run "pnpm exec playwright install chromium"`.
- Screenshot files: `<db name without extension>.screenshots/<session id>/<sha1 hex of the canonical URL>.png`, the path stored relative to the database's folder.
- Full-page screenshots are clipped at 16 384 px tall.
- Browser tests fail (never skip) when Chromium is missing, with the install command in the message.
- Lint and tsc error counts must not rise above the current baseline (tsc 3, lint 14).

## Review Focus

1. A non-UTF-8 page (`windows-1252`) rendered: its title's accented characters survive the fulfil step (test in Task 4).
2. A page whose own script throws: it still renders normally, not as a render error (test in Task 4).
3. Several renders at once (`maxConcurrency: 3`): every page gets exactly one row and the browser is closed at the end (test in Task 5).
4. A session saved before this change (no browser keys) loads with the browser defaults and its old options intact (test in Task 1).
5. A page taller than 16 384 px with full-page screenshots: a PNG exactly 16 384 px tall, no render error (test in Task 4).

---

### Task 1: Browser options model

**Files:**
- Modify: `src/crawler/types.ts`, `src/constants.ts`
- Create: `src/crawler/viewports.ts`, `src/crawler/viewports.test.ts`
- Test: `src/storage/sessions.test.ts`

**Interfaces:**
- Produces:
  - `type ScreenshotMode = 'off' | 'viewport' | 'full-page'`
  - `type ViewportPreset = 'large-desktop' | 'medium-desktop' | 'small-desktop' | 'large-mobile' | 'small-mobile' | 'custom'`
  - `interface Viewport { preset: ViewportPreset; width: number; height: number }`
  - `CrawlOptions` gains `blockAssets: boolean`, `renderWaitMs: number`, `screenshots: ScreenshotMode`, `viewport: Viewport` (and `renderJs`'s doc comment drops "not implemented").
  - `src/crawler/viewports.ts`: `VIEWPORT_PRESETS: readonly { preset: Exclude<ViewportPreset,'custom'>; label: string; width: number; height: number; mobile: boolean }[]` (order as in Global Constraints, largest first); `isMobileViewport(v: Viewport): boolean`; `viewportLabel(v: Viewport): string` (e.g. `Medium desktop 1366×768`, `Custom 1440×900`); `stepViewport(v: Viewport, dir: 1 | -1): Viewport` (cycles presets then `custom`; stepping onto `custom` keeps the current size); `parseViewportSize(text: string): { width: number; height: number } | null` (accepts `1440x900`, `1440×900`, spaces around `x`; each side an integer 200–4000).

- [ ] **Step 1: Write the failing tests** in `viewports.test.ts`:
  - `viewportLabel({preset:'medium-desktop',width:1366,height:768})` → `'Medium desktop 1366×768'`; custom 1440×900 → `'Custom 1440×900'`.
  - `stepViewport` from `medium-desktop` with `1` → `small-desktop`; with `-1` → `large-desktop`; from `small-mobile` with `1` → `{preset:'custom',width:360,height:640}`; from `custom` with `1` → `large-desktop`.
  - `isMobileViewport` true for both mobile presets only.
  - `parseViewportSize('1440x900')` → `{width:1440,height:900}`; `' 800 × 600 '` → parsed; `'199x900'`, `'1440x4001'`, `'abc'`, `'1440x'`, `'14.5x900'` → `null`.
  - In `sessions.test.ts`: a row whose `options_json` lacks every browser key (write it raw, as the crawl-scope legacy test does) reads back with `blockAssets:false`, `renderWaitMs:5000`, `screenshots:'off'`, `viewport:{preset:'medium-desktop',width:1366,height:768}` and its own `maxPages` kept.
- [ ] **Step 2: Run** `pnpm exec vitest run src/crawler/viewports.test.ts src/storage/sessions.test.ts` — Expected: FAIL (module missing / defaults absent).
- [ ] **Step 3: Implement** the types, defaults in `DEFAULT_CRAWL_OPTIONS`, and `viewports.ts`. Fix any test literal of `CrawlOptions` that no longer type-checks (e.g. `stats.test.ts`) by spreading `DEFAULT_CRAWL_OPTIONS` or adding the keys.
- [ ] **Step 4: Run** the two files, then `pnpm test` and `pnpm exec tsc --noEmit` — Expected: PASS; tsc count 3.
- [ ] **Step 5: Commit** `feat(options): browser rendering options and viewport presets`.

### Task 2: Options screen with a section sidebar

**Files:**
- Modify: `src/components/options-mode.ts`, `src/components/options-mode.test.ts`, `src/components/options.tsx`

**Interfaces:**
- Consumes: Task 1's types and `viewports.ts`.
- Produces (in `options-mode.ts`):
  - `type OptionsSection = 'crawl' | 'scope' | 'requests' | 'browser'`
  - `OPTIONS_SECTIONS: readonly { id: OptionsSection; label: string; fields: (keyof CrawlOptions)[] }[]` — Crawl: `maxConcurrency, requestDelayMs, maxPages, maxDepth`; Scope: `crawlScope, include, exclude`; Requests: `userAgent, respectRobotsTxt, robotsUserAgent`; Browser: `renderJs, blockAssets, renderWaitMs, screenshots, viewport`.
  - `nextSection(current: OptionsSection, dir: 1 | -1): OptionsSection` (wraps).
  - `fieldLocked(key: keyof CrawlOptions, mode: OptionsMode, options: CrawlOptions): boolean` — locked when not editable in `mode`, or when it is a Browser field other than `renderJs` and `renderJs` is false.
  - `screenshotLabel(m: ScreenshotMode): string` → `'Off' | 'Viewport' | 'Full page'`; `stepScreenshots(m, dir)` cycles off → viewport → full-page.
  - `renderJsLabel(on: boolean)` → `'On (headless Chromium)' | 'Off'`.
  - `BROWSER_MEMORY_NOTE = 'Each browser page uses about 100–300 MB of memory.'`
  - `ALL_FIELDS` gains the four new keys.

- [ ] **Step 1: Write the failing tests** in `options-mode.test.ts`:
  - The sections' fields together equal `ALL_FIELDS` as a set, with no key in two sections.
  - `nextSection('browser', 1)` → `'crawl'`; `nextSection('crawl', -1)` → `'browser'`.
  - `fieldLocked('blockAssets','edit',{...DEFAULT_CRAWL_OPTIONS, renderJs:false})` → true; with `renderJs:true` → false; `fieldLocked('renderJs','edit',…)` → false; every browser key is locked in `'runtime-only'` and `'read-only'`.
  - `stepScreenshots('full-page', 1)` → `'off'`; labels as above.
- [ ] **Step 2: Run** `pnpm exec vitest run src/components/options-mode.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, then rework `options.tsx` to the spec's layout: a left sidebar (fixed width 16) listing section labels with `▸` on the current one; the right pane lists only the current section's fields; Tab / Shift+Tab call `nextSection` and reset the field cursor to 0; ↑/↓ move within the section; ←/→ step `crawlScope`, the UA preset, `screenshots`, `viewport` and toggle booleans; Enter toggles booleans, edits numbers/text, edits the size as `WIDTHxHEIGHT` when `viewport.preset === 'custom'` (a `parseViewportSize` null shows `Size must be WIDTHxHEIGHT, 200–4000 px each` in red for 3 s and keeps the old value), and opens the list editor for patterns. `renderWaitMs` accepts integers 0–60000. Locked fields (per `fieldLocked`) render gray. The memory note shows in the Browser section when `renderJs` is on. The footer reads `Tab/Shift+Tab: section • ↑↓: field • Enter: edit/toggle • ←/→: change value • Esc: <Close | Close & Save>`. Keep the runtime-only/read-only/note banners.
- [ ] **Step 4: Run** `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint` — Expected: PASS, counts 3 / 14. Then launch `node dist/cli.js` after `pnpm build` in a pty (as the q-back check did), press Ctrl+O, Tab three times, and confirm the Browser section and greyed fields appear.
- [ ] **Step 5: Commit** `feat(options): section sidebar and Browser settings`.

### Task 3: Storage for rendering results

**Files:**
- Modify: `src/crawler/types.ts`, `src/storage/schema.ts`, `src/storage/pages.ts`, `src/storage/stats.ts`, `src/crawler/indexability.ts`, `src/crawler/engine.ts` (live stats error count only), `src/export/csv.ts`, `src/export/json.ts`, `src/export/index.ts`, `src/storage/paths.ts`, `src/storage/store.ts`, `src/sessions/lifecycle.ts`
- Test: `src/storage/pages.test.ts`, `src/storage/stats.test.ts`, `src/crawler/indexability.test.ts`, `src/export/csv.test.ts`, `src/storage/paths.test.ts`, `src/storage/store.test.ts`, `src/sessions/lifecycle.test.ts`

**Interfaces:**
- Produces:
  - `FetchStatus` gains `'render-error'`; `RedirectType` gains `'javascript'`; link edge type `'javascript-redirect'` (wherever the edge type union lives).
  - `PageData.screenshotPath: string | null` (relative to the database folder); `NewPage` includes it.
  - Migration 3: `ALTER TABLE pages ADD COLUMN screenshot_path TEXT;`
  - `deriveIndexability` adds reason `'render failed'` for `fetchStatus === 'render-error'`.
  - Stats (SQL and the engine's live counter) count `render-error` as an error.
  - `screenshotsRoot(dbPath: string): string` → `<dir>/<basename without extension>.screenshots`; `screenshotFile(dbPath: string, sessionId: number, canonicalUrl: string): { absolute: string; relative: string }` in `paths.ts`.
  - `removeSessionScreenshots(dbPath: string, sessionId: number): void` (recursive, ignores a missing folder) in `paths.ts`; called by `Store.deleteSession` and by `prepareRestart` after its transaction commits.
  - CSV gains a final `screenshot` column with the absolute path (empty when null); JSON pages carry `screenshotPath` (relative) and `screenshot` (absolute or null). `exportResults` passes `store.path` through.

- [ ] **Step 1: Write the failing tests:**
  - pages: upsert a page with `screenshotPath: 'crawls.screenshots/1/ab.png'`, `fetchStatus: 'render-error'`, `redirectType: 'javascript'` and read it back equal; a page without one reads `null`.
  - a database at schema version 2 (built with the first two migrations) opens and upgrades to 3, keeping existing rows with `screenshotPath: null`.
  - stats: a `render-error` row counts in `errors`.
  - indexability: `render-error` → not indexable, reasons include `'render failed'`.
  - paths: `screenshotsRoot('/d/crawls.db')` → `'/d/crawls.screenshots'`; `screenshotFile('/d/crawls.db', 3, 'https://e.com/')` → relative `crawls.screenshots/3/<sha1('https://e.com/')>.png` and the matching absolute path.
  - store / lifecycle: with a file at the session's screenshot folder, `deleteSession` removes the folder and `prepareRestart` removes it too; another session's folder survives.
  - csv: `CSV_COLUMNS` ends with `'screenshot'` and a row's value is the absolute path.
- [ ] **Step 2: Run** those test files — Expected: FAIL.
- [ ] **Step 3: Implement.** Keep `MIGRATIONS` append-only.
- [ ] **Step 4: Run** `pnpm test`, tsc, lint — Expected: PASS, 3 / 14.
- [ ] **Step 5: Commit** `feat(storage): render-error status, javascript redirects and screenshot paths`.

### Task 4: The renderer

**Files:**
- Modify: `package.json` (add `playwright`, pinned to the installed major), `pnpm-lock.yaml`
- Create: `src/crawler/renderer.ts`, `src/crawler/renderer.test.ts`, `src/test-support/chromium.ts`

**Interfaces:**
- Consumes: Task 1's `Viewport`, `isMobileViewport`.
- Produces:
  - `interface RendererOptions { userAgent: string; viewport: Viewport; blockAssets: boolean; renderWaitMs: number; screenshots: ScreenshotMode; navigationTimeoutMs?: number /* default 30000 */; executablePath?: string /* test seam */ }`
  - `interface RenderInput { url: string; status: number; headers: Record<string, string>; body: string }`
  - `interface RenderResult { html: string; clientRedirect: string | null; screenshot: Buffer | null; screenshotError: string | null }`
  - `class RenderError extends Error { readonly kind: 'page' | 'crash' | 'closed' }`
  - `class Renderer { static launch(opts: RendererOptions): Promise<Renderer>; render(input: RenderInput): Promise<RenderResult>; close(): Promise<void>; readonly crashes: number }`
  - `CHROMIUM_MISSING_MESSAGE` = the Global Constraints message; `Renderer.launch` rejects with an `Error` of exactly that message when Playwright reports a missing executable, otherwise with the launch error.
  - `MAX_SCREENSHOT_HEIGHT = 16384`.
  - `requireChromium(): Promise<void>` in `src/test-support/chromium.ts`: throws `CHROMIUM_MISSING_MESSAGE` when `chromium.executablePath()` does not exist.
- Behaviour (spec "The renderer"): fulfil the first main-frame navigation with `status`, the passed headers minus `content-encoding`, `content-length`, `transfer-encoding`, `set-cookie`, with `content-type: text/html; charset=utf-8` and the body as UTF-8; abort later main-frame navigations, keeping the first whose URL differs from the rendered URL other than by fragment as `clientRedirect`; abort `image`/`media`/`font` when `blockAssets`; `waitUntil: 'load'` within the navigation timeout, then race network-idle (500 ms) against `renderWaitMs`; screenshot with `fullPage` per mode, clipping to `MAX_SCREENSHOT_HEIGHT` (a failed screenshot sets `screenshotError`, never throws); `page.content()`; close the page in `finally`. Errors: our own `close()` in progress → `closed`; browser disconnected otherwise → `crash` (relaunch once on the next `render`; a second crash → every later `render` rejects with `crash` and `crashes === 2`); anything else (timeout, navigation error) → `page`.

- [ ] **Step 1: Add the dependency:** `pnpm add playwright@<major matching an installed ~/.cache/ms-playwright revision>`; if none matches, `pnpm exec playwright install chromium`. Expected: `node -e "require('playwright').chromium.executablePath()"` prints an existing path.
- [ ] **Step 2: Write the failing tests** (`renderer.test.ts`, `beforeAll(requireChromium)`, a fixture site per test, 30 s timeouts):
  - **JS content:** body `<title>shell</title><body><script>document.title='Rendered';document.body.innerHTML='<h1>Hi</h1><a href="/x">x</a>'</script>` → `html` contains `<title>Rendered</title>`, `<h1>Hi</h1>`, `href="/x"`; the fixture saw no request for `/` (the document was fulfilled, not fetched).
  - **Script redirect:** `location.href='/next'` → `clientRedirect === <base>/next`; the fixture saw no request for `/next`.
  - **Fragment and reload ignored:** `location.hash='#a'` → `clientRedirect === null`.
  - **Third-party asset allowed:** a script tag pointing at a second fixture site on `127.0.0.2` is requested (that site's `requests` has it).
  - **blockAssets:** an `<img src="/i.png">` is requested when `false` and not when `true`.
  - **Wait capped:** a page that polls `fetch('/poll')` every 100 ms forever with `renderWaitMs: 1000` resolves in under 1000 + 3000 ms; with `renderWaitMs: 0` the poll count seen by the fixture is ≤ 2.
  - **Mobile viewport:** `small-mobile` → a script writing `window.innerWidth` into the title gives `360`; `medium-desktop` gives `1366`.
  - **Screenshots:** `viewport` → PNG (bytes 0–7 are the PNG signature) whose IHDR width/height (bytes 16–23, big-endian) equal 1366×768; `full-page` on a 3000 px tall page → height 3000; `off` → `screenshot === null`.
  - **Review Focus 5:** `full-page` on a 20 000 px tall page → height exactly 16 384, no error.
  - **Review Focus 1:** headers `content-type: text/html; charset=windows-1252` and body string `<title>Café</title>` (already decoded) → rendered title `Café`.
  - **Review Focus 2:** a page whose script does `throw new Error('boom')` before setting the title → resolves normally with the title set by a later script tag.
  - **Crash:** start a render of a never-idle page with `renderWaitMs: 10000`, then call the test-only `(renderer as any).browser.close()` → rejects with `RenderError` kind `crash`; the next render succeeds (relaunched); a second crash → `crashes === 2` and the next render rejects with kind `crash`.
  - **Closed:** start a render, call `renderer.close()` → rejects with kind `closed`.
  - **Missing Chromium:** `Renderer.launch({..., executablePath: '/nonexistent/chrome'})` rejects with `CHROMIUM_MISSING_MESSAGE`.
- [ ] **Step 3: Run** `pnpm exec vitest run src/crawler/renderer.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 4: Implement `renderer.ts`.**
- [ ] **Step 5: Run** the file 3 times in a row — Expected: PASS every time (no flake). Then `pnpm test`, tsc, lint, `pnpm build` — Expected: PASS, 3 / 14, `dist/cli.js` built with `playwright` external.
- [ ] **Step 6: Commit** `feat(render): headless Chromium renderer`.

### Task 5: Rendering in the engine

**Files:**
- Modify: `src/crawler/engine.ts`
- Create: `src/crawler/engine.render.test.ts`

**Interfaces:**
- Consumes: `Renderer`, `RenderError`, `CHROMIUM_MISSING_MESSAGE` (Task 4); `screenshotFile` (Task 3); new statuses and types (Task 3).
- Produces: `EngineTuning.rendererFactory?: (opts: RendererOptions) => Promise<Renderer>` (test seam; default `Renderer.launch`).
- Behaviour:
  - `start()`: when `renderJs`, launch the renderer before `crawler.run()`. A launch failure calls `onCrawlError` with the error's message, ends the session `stopped` with the lock released, and does not run the crawler.
  - The `html` branch with `renderJs`: render with `{ url: request.url, status, headers (from response), body: context.body as string }`. On success, run extractors and `extractLinks` on `cheerio.load(result.html)` with the HTTP `response`. Redirect rule: extractor `metaRefreshUrl` wins (`'meta-refresh'`, edge `'meta-refresh'`); else `clientRedirect` (`'javascript'`, edge `'javascript-redirect'`); the target is followed through `admitRedirect` / `queueRedirect` as meta refresh is today. A screenshot buffer is written to `screenshotFile(store.path, sessionId, url).absolute` (mkdir -p) and its `relative` stored as `screenshotPath`; a write error or `screenshotError` logs a console warning and leaves `screenshotPath: null`.
  - `RenderError` kind `page`: if `request.retryCount < maxRetries`, throw (crawlee retries). Otherwise record the row from the raw HTML (today's path) with `fetchStatus: 'render-error'`, `errorMessage: 'render failed: <message>'`, indexability from `deriveIndexability`, raw links queued as today, and log a WARNING.
  - Kind `crash` or `closed`: throw `RequestThrottledError` (requeued without using a retry, no row). When `renderer.crashes >= 2`, call `onCrawlError(new Error('Chromium crashed twice; the crawl was stopped'))` and end the crawl `stopped`.
  - Handler timeout with `renderJs`: `requestHandlerTimeoutSecs` grows by `30 + renderWaitMs/1000 + 30`.
  - `stop()`, `abort()` and the natural finish close the renderer (awaited where the method is async; fire-and-forget in `abort()`).
  - With `renderJs` off nothing changes: no renderer is created.

- [ ] **Step 1: Write the failing tests** (`engine.render.test.ts`, real Chromium via `requireChromium`, fixture site on 127.0.0.1, no `HostMapClient` because the browser resolves real hosts):
  - **SPA crawl:** `/` is a shell whose script injects `<title>Home</title>`, an `<h1>` and links to `/a` and `/b` (each also script-built) → rows for `/`, `/a`, `/b` with titles from the scripts, `fetchStatus 'ok'`, `outlinksCount` from the rendered DOM; with `renderJs: false` the same site yields one row with an empty title.
  - **JS redirect:** `/` sets `location='/next'` → `/` row has `redirectType 'javascript'`, `redirectUrl <base>/next`, an edge of type `'javascript-redirect'`, and `/next` is crawled. A JS redirect to `http://other.test/` is recorded but not fetched.
  - **Meta refresh wins:** a page with `<meta http-equiv="refresh" content="30;url=/m">` and a script redirect to `/j` → `redirectType 'meta-refresh'`, `redirectUrl <base>/m`.
  - **Render error:** a `rendererFactory` whose `render` always rejects with `RenderError('page')` → after the retries one row with `fetchStatus 'render-error'`, `errorMessage` starting `render failed:`, `isIndexable false`, raw-HTML title, and the raw links queued; `render` was called `maxRetries + 1` times.
  - **Crash:** a factory whose first `render` rejects with kind `crash` and later succeeds → the page has one `ok` row; a factory whose `crashes` reaches 2 → `onCrawlError` called with the crash message and the session `stopped`.
  - **Missing Chromium:** a factory rejecting with `CHROMIUM_MISSING_MESSAGE` → `onCrawlError` with that message, session `stopped`, no rows, lock released.
  - **Screenshots:** `screenshots: 'viewport'` with the store at a temp file path → each `ok` row has `screenshotPath` `<name>.screenshots/<sid>/<sha1>.png` and the file exists.
  - **Review Focus 3:** `maxConcurrency: 3`, 6 pages → 6 rows, one each, and the renderer's `close` was called once after the crawl.
  - **Stop mid-render:** `engine.stop()` while a render of a never-idle page is in flight → that page has no row and its URL is still in the queue (pending).
- [ ] **Step 2: Run** `pnpm exec vitest run src/crawler/engine.render.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file 3 times, then `pnpm test` (all existing HTTP-mode tests untouched and green), tsc, lint.
- [ ] **Step 5: Commit** `feat(engine): render pages in headless Chromium when enabled`.

### Task 6: Screenshots in page detail, docs and roadmap

**Files:**
- Create: `src/viewer.ts`, `src/viewer.test.ts`
- Modify: `src/components/page-detail.tsx`, `README.md`, `docs/screaming-frog-feature-roadmap.md`

**Interfaces:**
- Consumes: `PageData.screenshotPath` (Task 3), `store.path`.
- Produces: `viewerCommand(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, file: string): { cmd: string; args: string[] }` — `darwin` → `open`; `win32` → `cmd /c start "" <file>`; linux with `WSL_DISTRO_NAME` set → `wslview`; other linux → `xdg-open`. `openInViewer(file: string): Promise<{ ok: true } | { ok: false; message: string }>` spawns detached, resolves `ok: false` with `No image viewer found; the screenshot is at <file>` on `ENOENT` or a non-zero exit.

- [ ] **Step 1: Write the failing tests** for `viewerCommand` (the four cases).
- [ ] **Step 2: Run** `pnpm exec vitest run src/viewer.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `viewer.ts`; in page detail, add a `Screenshot` field showing the relative path (or `—`), and `v` opens the absolute path (`path.join(dirname(store.path), screenshotPath)`) via `openInViewer`, showing its message for 3 s on failure; `v` does nothing when there is no screenshot. Add `v Screenshot` to the detail footer when the page has one.
- [ ] **Step 4: Docs.** README: install step `pnpm exec playwright install chromium` (only for JavaScript rendering); the Options screen's sections and keys; a "JavaScript rendering" section covering what is rendered, scope of asset requests, asset blocking, the wait, screenshots (folder, CSV column, `v`), window sizes, client-side redirects, `render-error`, memory and speed; the `javascript` redirect type and `screenshot` column in the export notes; `v` in the page detail key table. Roadmap: F34 struck out as done (as the earlier entries are), and the Phase 5 mention struck out.
- [ ] **Step 5: Run** `pnpm test`, tsc, lint, `pnpm build` — Expected: PASS, 3 / 14. Then a manual run: `node dist/cli.js` against a local SPA fixture with rendering and full-page screenshots on; confirm titles appear, a PNG exists under the screenshots folder, and `v` in page detail launches the viewer (or shows the no-viewer message).
- [ ] **Step 6: Commit** `feat(tui): open screenshots from page detail; document JS rendering`.
