# Part B: Tier 0 Features (F1–F5) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On top of Part A's SQLite sessions:
- Apply depth, robots.txt and User-Agent (F1).
- Add include/exclude patterns (F2).
- Record every redirect hop and every 4xx/5xx, 429, non-HTML and network failure as a correct row (F3).
- Store the link graph (F4).
- Add a post-crawl analysis phase with redirect chains and inlink counts (F5).

**Architecture:**
- A `scope.ts` module owns what gets enqueued.
- A wrapper HTTP client returns redirects and error responses unfollowed and unparsed, so the request handler sees every status.
- A links extractor plus `LinkRepo` store edges.
- `src/analysis/` runs SQL-based analyses after the crawl.

**Tech Stack:** as Part A. Adds `@crawlee/impit-client@4.0.0` as a direct dependency (already installed transitively; prebuilt, no build script).

**Spec:** [docs/superpowers/specs/2026-12-15-sqlite-sessions-and-tier0-design.md](../specs/2026-12-15-sqlite-sessions-and-tier0-design.md), sections 5.5a–5.11. **Requires Part A complete:** [2026-12-15-part-a-sqlite-sessions.md](2026-12-15-part-a-sqlite-sessions.md). Its Interfaces blocks (`Store`, `PageData`, `NewPage`, `CrawlEngine`, `SqliteRequestManager`, `startFixtureSite`, `runExtractors`, `deriveIndexability`) are used here unchanged.

## Global Constraints

- All of Part A's Global Constraints apply.
- **Scope options are locked on resume:** depth, robots.txt, `userAgent`, `robotsUserAgent`, `include`, `exclude`, start URL, `scope_host`.
- **Patterns:** include/exclude are regex source strings, compiled `new RegExp(src, 'i')`, matched against the full canonical URL. They are never applied to the start URL.
- **Depth:** `maxCrawlDepth = options.maxDepth`. 0 = start URL only. Redirect targets count as one level deeper.
- **Retries:** `maxRequestRetries: 2`. 5xx and 429 are retried by the handler. On a 429, wait `Retry-After` seconds (capped at 60) or 10 s if absent.
- **Crawler options:**
  - `blockedStatusCodes: []`
  - `ignoreHttpErrorStatusCodes` = 500–599 and 429
  - `ignoreTlsErrors: true`
- **Shim header:** `x-mumbling-toad-content-type`.
- **Internal links:** host equals the start URL host or `scope_host`. Other subdomains are external.
- **Max pages and "pages crawled":** count fetched rows, every `fetch_status` except `blocked-robots`.
- **Gates per task:** same as Part A (tests green; tsc and lint not above baseline).

## Review Focus

1. **Redirect loop** (`/a` → `/b` → `/a`). The crawl terminates, and analysis reports one chain with `is_loop = 1`. Owner: Task 4 (crawl terminates) and Task 6 (pure-cycle chain).
2. **Start URL disallowed by robots.txt.** One `blocked-robots` row, session `finished`, no hang. Owner: Task 1.
3. **Odd `Location` headers:**
   - relative (`/x`) and protocol-relative (`//host/x`) are resolved
   - empty or malformed gives a redirect row with `redirectUrl null`, `errorMessage 'invalid Location header'`, and nothing enqueued

   Owner: Task 4.
4. **Invalid regex typed into include/exclude.** Rejected inline with the error, never saved to options. Owner: Task 2.
5. **A page with 5,000 links.** All edges stored in one buffered op. The detail Outlinks list pages through them without loading all. Owner: Task 5.

---

### Task 1: F1 — depth, robots.txt, User-Agent presets, blocked rows

**Files:**
- Modify: `src/crawler/types.ts` (`CrawlOptions.robotsUserAgent: string`), `src/constants.ts` (`UA_PRESETS`, default `robotsUserAgent: 'MumblingToad'`), `src/crawler/engine.ts`, `src/components/options.tsx`, `src/components/sidebar.tsx`
- Create: `src/crawler/user-agents.ts`
- Test: `src/crawler/user-agents.test.ts`, `src/crawler/engine.scope.test.ts`

**Interfaces:**
- Produces:

```ts
export interface UaPreset { id: string; label: string; userAgent: string; robotsUserAgent: string }
export const UA_PRESETS: readonly UaPreset[];   // order and robots tokens below
export function cyclePreset(current: Pick<CrawlOptions, 'userAgent' | 'robotsUserAgent'>, dir: 1 | -1):
  Pick<CrawlOptions, 'userAgent' | 'robotsUserAgent'>;   // custom UA -> first preset (dir 1) / last (dir -1)
```

**Presets** (copy verbatim):

| id | label | userAgent | robotsUserAgent |
| --- | --- | --- | --- |
| `mumblingtoad` | MumblingToad | `MumblingToad SEO Crawler/1.0` | `MumblingToad` |
| `googlebot-smartphone` | Googlebot Smartphone | `Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)` | `Googlebot` |
| `googlebot-desktop` | Googlebot Desktop | `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/142.0.0.0 Safari/537.36` | `Googlebot` |
| `bingbot` | Bingbot | `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/142.0.0.0 Safari/537.36` | `bingbot` |
| `chrome-desktop` | Chrome Desktop | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36` | `*` |

**Engine:**
- `maxCrawlDepth: options.maxDepth`
- `respectRobotsTxtFile: options.respectRobotsTxt ? { userAgent: options.robotsUserAgent } : false`
- A pre-navigation hook sets `request.headers['user-agent'] = options.userAgent`
- `onSkippedRequest({ url, reason })`: for `reason === 'robotsTxt'`, buffer a `NewPage` with:
  - `fetchStatus 'blocked-robots'`, `statusCode null`, `crawlDepth -1` (rendered `—`)
  - `isIndexable false`, `indexabilityReasons ['blocked by robots.txt']`
  - and increment `stats.blockedByRobots`

  Other reasons: ignored.

**Options UI:**
- Labels: "Crawl Depth (0 = start page only)".
- User-Agent field: ←/→ calls `cyclePreset`; the label shows the preset name or "Custom".
- New text field "robots.txt User-Agent".

**Sidebar:** a "Blocked (robots.txt)" line.

- [ ] **Step 1: Write failing tests**
  - `cyclePreset`:
    - from MumblingToad, dir 1, gives Googlebot Smartphone with `robotsUserAgent 'Googlebot'`
    - from the last preset, dir 1, wraps to the first
    - from a custom UA, dir 1, gives the first preset
  - Engine (fixture site `/` → links to `/a`, `/private/x`, `/b`; `/a` → `/a/deep`; `robots.txt` = `User-agent: Googlebot\nDisallow: /private`):
    - Googlebot Desktop preset: a `/private/x` row with `blocked-robots`; the fixture never received `/private/x`; `stats.blockedByRobots === 1`.
    - The same with the MumblingToad preset: `/private/x` is fetched (the rule only targets Googlebot).
    - `respectRobotsTxt false` with Googlebot: `/private/x` is fetched.
    - `maxDepth 1`: `/a/deep` is not crawled, and `/a` has `crawlDepth 1`.
    - `maxDepth 0`: only `/`.
    - The fixture saw `user-agent` equal to the preset string on every request.
    - **Review Focus 2:** robots `Disallow: /` for Googlebot gives exactly one row (`blocked-robots`) and the session `finished` within 10 s.
- [ ] **Step 2:** Run `pnpm test src/crawler/user-agents.test.ts src/crawler/engine.scope.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as specified. If impit's fingerprint overrides the header (the UA test fails), disable fingerprint headers for the crawler's client. Note what was needed in the commit body.
- [ ] **Step 4:** Run the tests and the gates. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): apply crawl depth, robots.txt and user-agent options (F1)`.

### Task 2: F2 — include/exclude patterns

**Files:**
- Create: `src/crawler/scope.ts`, `src/components/pattern-list-editor.tsx`
- Modify: `src/crawler/types.ts` (`include: string[]; exclude: string[]`, default `[]`), `src/constants.ts`, `src/crawler/engine.ts`, `src/components/options.tsx`
- Test: `src/crawler/scope.test.ts`, extend `src/crawler/engine.scope.test.ts`

**Interfaces:**
- Produces:

```ts
export function validatePattern(src: string): string | null;       // null = valid, else the RegExp error message
export function compilePatterns(srcs: readonly string[]): RegExp[]; // flags 'i'
export interface Scope { hosts: Set<string>; include: RegExp[]; exclude: RegExp[] }
export function createScope(startUrl: string, options: CrawlOptions, scopeHost: string | null): Scope;
export function isInternal(url: string, scope: Scope): boolean;     // host in scope.hosts
export function passesPatterns(url: string, scope: Scope): boolean; // include empty or any match, and no exclude match
export function addScopeHost(scope: Scope, host: string): void;
```

**Engine (until Task 5 replaces enqueueing):** `enqueueLinks({ strategy: 'all', transformRequestFunction })`. The transform returns `false` unless `isInternal && passesPatterns`, and sets the canonical `uniqueKey` from Part A. *(Filtering in the transform, not crawlee's `include`, keeps one scope implementation for links, redirects and meta refresh.)*

**Pattern list editor:**
- ↑↓ select, `a` add, Enter edit, `d` delete, Esc back.
- On save, `validatePattern`. If invalid, show the error under the line in red and keep editing. The pattern is never stored.
- Options gets two list fields, "Include patterns (regex)" and "Exclude patterns (regex)", showing `n patterns`.

- [ ] **Step 1: Write failing tests**
  - `validatePattern('(')` returns a non-null string; `validatePattern('/blog/')` returns null.
  - `passesPatterns`:
    - include `['/blog/']`: `/blog/x` true, `/shop` false.
    - exclude `['\\?page=']`: `/blog/x?page=2` false.
    - matching is case-insensitive.
  - `isInternal`: start `https://example.com/` with scopeHost `www.example.com` makes both hosts internal; `blog.example.com` is not.
  - Engine:
    - include `['/blog/']` crawls `/` (start, never filtered) and `/blog/*`, not `/shop`.
    - exclude `['/blog/old']` skips it.
  - **Review Focus 4:** a pure test of the editor's save reducer (`applyPatternEdit(list, index, value): { list: string[]; error: string | null }`, exported from the editor file) with `'('` returns the unchanged list and an error.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the tests and the gates. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): add include/exclude URL patterns (F2)`.

### Task 3: F3 spike — manual-redirect HTTP client with response shim

**Files:**
- Modify: `package.json` (`"@crawlee/impit-client": "4.0.0"`), `pnpm-lock.yaml`
- Create: `src/crawler/http-client.ts`
- Test: `src/crawler/http-client.test.ts`

**Interfaces:**
- Produces:

```ts
export const ORIGINAL_CONTENT_TYPE_HEADER = 'x-mumbling-toad-content-type';
export function isHtmlType(contentType: string): boolean;          // text/html or application/xhtml+xml
export function needsShim(status: number, contentType: string): boolean; // 3xx || 429 || >=500 || !isHtmlType
export class ManualRedirectHttpClient implements IHttpClient {
  constructor(inner?: IHttpClient);                               // default new ImpitHttpClient()
  sendRequest(request: Request, options?: SendRequestOptions): Promise<Response>;
}
export function originalContentType(response: Response): string; // shim header ?? content-type ?? ''
```

**`sendRequest`:** re-creates the request with `redirect: 'manual'` and calls `inner.sendRequest`. If `needsShim`:
- `await response.body?.cancel()`
- return `new Response('', { status, statusText, headers })` with the original headers, `content-type: text/html`, and `ORIGINAL_CONTENT_TYPE_HEADER` set to the original value (when it differs)

Keep the response's `url` (use crawlee's `ResponseWithUrl` from `@crawlee/http-client` if plain `Response` loses it).

- [ ] **Step 1: Write failing tests** (fixture site, real `CheerioCrawler` with `httpClient: new ManualRedirectHttpClient()`, `ignoreHttpErrorStatusCodes` 500–599 and 429, `blockedStatusCodes: []`, `maxRequestRetries: 0`; the handler records `{ url, status, originalContentType, location }`):
  - `/old` 301 `Location: /new` gives a handler call with status 301 and location `/new`. The fixture did **not** receive `/new` (nothing followed it).
  - `/doc.pdf` 404 `application/pdf` with a 2 MB body: the handler sees 404 and `application/pdf`. The fixture route records `res.writableFinished === false` at socket close, meaning the body was not fully sent.
  - `/err` 500 and `/limit` 429 reach the handler with their status, not `failedRequestHandler`.
  - `/denied` 403 HTML reaches the handler with 403.
  - `/set` 301 with `Set-Cookie: a=1` → `/check`, enqueued manually: the fixture sees `cookie: a=1` on `/check`.
  - The `user-agent` set in a pre-navigation hook arrives unchanged.
- [ ] **Step 2:** Run `pnpm test src/crawler/http-client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **If** a synthetic `Response` fails crawlee's parse path, or impit ignores `redirect: 'manual'`, apply the spec 5.6 fallback for content type (`additionalMimeTypes`). For redirects, try `FetchHttpClient` as `inner` before anything else.
  - Record the outcome in a `## Spike outcome` section at the end of this plan. **Stop and report to the user** if neither works, before Task 4.
- [ ] **Step 4:** Run the tests and the gates. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): add manual-redirect http client with response shim (F3 spike)`.

### Task 4: F3 — redirect rows, meta refresh, error rows, scope host

**Files:**
- Create: `src/crawler/extractors/meta-refresh.ts`, `src/crawler/handle-response.ts` (pure decision function)
- Modify: `src/crawler/engine.ts`, `src/crawler/extractors/index.ts`, `src/constants.ts` (column `{ key: 'redirectUrl', label: 'Redirect To', minWidth: 20, priority: 5 }`, later priorities shift by one), `src/export/csv.ts` (add `redirectUrl, redirectType`), `src/components/page-detail.tsx`
- Test: `src/crawler/handle-response.test.ts`, `src/crawler/extractors/extractors.test.ts`, `src/crawler/engine.redirects.test.ts`

**Interfaces:**
- Consumes: `ManualRedirectHttpClient`, `originalContentType`, `isHtmlType` (Task 3); `Scope`, `isInternal`, `passesPatterns`, `addScopeHost` (Task 2).
- Produces:

```ts
export type ResponseDecision =
  | { kind: 'redirect'; status: number; target: string | null; error?: 'invalid Location header' }
  | { kind: 'retry'; waitMs: number }
  | { kind: 'error-row'; status: number }
  | { kind: 'non-html'; status: number; contentType: string }
  | { kind: 'html'; status: number };
export function decideResponse(input: { status: number; headers: Headers; url: string; retryCount: number;
  maxRetries: number }): ResponseDecision;
// meta-refresh extractor adds to ExtractedFields:
metaRefreshUrl: string | null;   // resolved absolute, from <meta http-equiv="refresh" content="N; url=...">, case-insensitive
```

**`decideResponse` rules:**
- 3xx: `target = canonicalizeUrl(Location, url)`, or `null` with an error when Location is empty or invalid.
- 429 / ≥ 500 with `retryCount < maxRetries`: `retry`. `waitMs` = `Retry-After` seconds × 1000 capped at 60,000 for 429, 10,000 if absent; 0 for 5xx.
- 429 / ≥ 500 otherwise: `error-row`.
- Non-HTML original type: `non-html`.
- Otherwise: `html`.

**Engine handler** (spec 5.7):
- `redirect`: row with `fetchStatus 'redirect'`, `redirectUrl`, `redirectType = String(status)` (only 301/302/303/307/308; others get `null` type, still a redirect row).
- `retry`: sleep `waitMs`, then throw `new Error('retry ' + status)`; crawlee retries.
- `error-row`: `fetchStatus 'http-error'`, no extraction.
- `non-html`: `fetchStatus 'non-html'`, `contentType` original. **Remove** the old `failedRequestHandler` content-type regex path.
- `html`: extract. `fetchStatus = status >= 400 ? 'http-error' : 'ok'`. If `metaRefreshUrl`, set `redirectType 'meta-refresh'` and `redirectUrl`, and enqueue it like a redirect target.
- **Enqueueing a redirect target:** `context.addRequests([{ url: target, uniqueKey: target, userData: { redirectedFrom: request.url, startChain: request.userData.startChain } }])`, only if `isInternal && passesPatterns`, or if the chain is the start chain (below).
- **Start chain:** the start request has `userData.startChain = true`. While a redirect in the start chain points to a new host, call `addScopeHost(scope, host)` and `store.sessions.update(id, { scopeHost: host })`. This adopts the final host. Scope host is read back on resume via `createScope`.
- **Detail view:** shows Redirect To and Redirect Type.

- [ ] **Step 1: Write failing tests**
  - `decideResponse` (pure): 301 with `Location: /x` from `https://e.com/a/b` gives target `https://e.com/x`; `//cdn.e.com/y` gives `https://cdn.e.com/y`; empty Location gives `target null` with the error (Review Focus 3); 429 with `Retry-After: 120` and retryCount 0 gives `retry` with waitMs 60000; 429 at retryCount 2 gives `error-row`; 503 at retryCount 0 gives `retry` with waitMs 0.
  - Meta refresh extractor: `content="0; URL='/next'"` gives an absolute `/next`; no tag gives `null`.
  - Engine (fixture):
    - `/` links to `/old`; `/old` 301 → `/mid`; `/mid` 302 → `/new` (200). Rows for `/old` (301, redirectUrl `/mid`), `/mid` (302), `/new` (200). `/new` has `crawlDepth` = depth(`/old`) + 2.
    - `/a` 301 → `/a/`: both rows exist, and `/a/` is 200 (the uniqueKey regression).
    - `/loop1` → `/loop2` → `/loop1`: the crawl finishes within 10 s with 2 redirect rows (Review Focus 1).
    - `/to500` 301 → `/500` (always 500): `/500` is `http-error` 500, fetched 3 times (1 + 2 retries).
    - `/doc.pdf` 404 `application/pdf`: `non-html`, statusCode 404, contentType `application/pdf`.
    - 401 and 403 pages are `http-error` rows with those statuses.
    - **Start chain:** start `http://localhost:<port>/` → 301 to `http://127.0.0.1:<port>/` (a different host string): pages linked from the target are crawled, and `session.scopeHost === '127.0.0.1'`.
    - An external redirect target from a non-start page is recorded on the row but not fetched.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the tests and the gates. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): record redirect hops, meta refresh and error responses as rows (F3)`.

### Task 5: F4 — link graph

**Files:**
- Create: `src/crawler/extractors/links.ts`, `src/storage/links.ts`
- Modify: `src/storage/store.ts` (`links: LinkRepo`), `src/storage/pages.ts` (`clearSession` already covers links), `src/crawler/engine.ts`, `src/components/page-detail.tsx`, `src/export/csv.ts` (`outlinksCount`)
- Test: `src/crawler/extractors/links.test.ts`, `src/storage/links.test.ts`, `src/components/detail-sections.test.ts`

**Interfaces:**
- Produces:

```ts
export interface ExtractedLink { url: string; type: 'hyperlink' | 'canonical'; anchor: string; rel: string; nofollow: boolean; position: number }
export function extractLinks(ctx: ExtractContext): ExtractedLink[];
export type LinkType = 'hyperlink' | 'canonical' | 'redirect' | 'meta-refresh';
export interface LinkInput { toUrl: string; type: LinkType; anchor: string; rel: string; nofollow: boolean; isInternal: boolean; position: number }
export interface LinkRow extends LinkInput { fromUrl: string }
export class LinkRepo { constructor(db: DatabaseSync, urls: UrlRepo);
  replaceFrom(sessionId: number, fromUrl: string, links: readonly LinkInput[]): void;   // delete then insert, one call = one op
  inlinks(sessionId: number, url: string, offset: number, limit: number): LinkRow[];
  outlinks(sessionId: number, url: string, offset: number, limit: number): LinkRow[];
  countInlinks(sessionId: number, url: string): number; countOutlinks(sessionId: number, url: string): number; }
export type DetailSection = 'fields' | 'inlinks' | 'outlinks';
export function nextDetailSection(current: DetailSection, dir: 1 | -1): DetailSection;
```

**`extractLinks`:**
- Reads `a[href]` and `link[rel~=canonical]`.
- Base is `<base href>` resolved against finalUrl, else finalUrl.
- Skips `javascript:`, `mailto:`, `tel:`, `data:` and `#`-only hrefs.
- `url = canonicalizeUrl(href, base)` (fragment dropped). Unparseable hrefs are skipped.
- `anchor` is whitespace-collapsed text, or `img[alt]` if text is empty, truncated to 500 chars.
- `nofollow = /\bnofollow\b/i.test(rel)`.
- `position` is document order, from 0.

**Engine:**
- HTML pages: `links.replaceFrom(...)` in the **same buffered op** as `pages.upsert`. `isInternal` comes from `isInternal(url, scope)`. `outlinksCount` = number of hyperlink edges.
- Redirect and meta-refresh rows: one edge of that type to the target.
- **Enqueueing switches to** `context.addRequests(urls, { transformRequestFunction })`, with `urls` = internal hyperlink targets passing `passesPatterns`, deduped. Nofollow links are still enqueued.
- `enqueueLinks` is no longer used.

**Detail view:**
- Tab cycles `fields → inlinks → outlinks`.
- The lists page through 20 rows at a time via `inlinks/outlinks(offset, 20)`.
- Columns: URL, anchor, rel (outlinks also show int/ext).
- Enter on a row opens that URL's detail if `pages.getByUrl` finds it, else shows a status message "Not crawled".

- [ ] **Step 1: Write failing tests**
  - `extractLinks`:
    - relative, absolute, `<base href="/sub/">` resolution
    - fragment stripped
    - `mailto:`/`javascript:`/`#top` skipped
    - an image-only link gets the alt text as anchor
    - `rel="nofollow ugc"` gives `nofollow true`
    - a canonical link has type `canonical`
    - positions are ascending
  - `LinkRepo`:
    - `replaceFrom` twice for one page leaves only the second set
    - `inlinks` for a target returns rows from two sources
    - paging with offset/limit works
  - **Review Focus 5:** a page with 5,000 links: `replaceFrom` runs inside one transaction. Spy on `exec('BEGIN IMMEDIATE')`, called once per flush. `outlinks(…, 0, 20)` returns 20 rows.
  - `nextDetailSection`: wraps both directions.
  - Engine: on the fixture, `/` links `/a` twice with different anchors plus one external link. `/a` has 2 inlinks with both anchors. The external edge has `isInternal false` and wasn't fetched. `/` has `outlinksCount 3`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the tests and the gates. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): store link graph and show inlinks/outlinks in detail view (F4)`.

### Task 6: F5 — analysis phase, redirect chains, inlink counts

**Files:**
- Create: `src/analysis/index.ts`, `src/analysis/redirect-chains.ts`, `src/analysis/inlink-counts.ts`
- Modify: `src/crawler/engine.ts` (run after natural finish, before `onCrawlComplete`), `src/app.tsx` (`a` key, progress state), `src/components/status-bar.tsx` (`a Analyze` hint when not crawling; progress text), `src/components/page-detail.tsx` (chain display), `src/constants.ts` (columns `crawlDepth` "Depth" minWidth 7, `inlinksCount` "Inlinks" minWidth 9), `src/export/csv.ts` (`inlinksCount, uniqueInlinksCount`), `README.md`, `docs/screaming-frog-feature-roadmap.md` (Known gaps: remove options-not-applied, redirects-invisible, no-link-graph, one-reason, no-post-crawl; mark F1–F5 and F25 done in the overview table)
- Test: `src/analysis/redirect-chains.test.ts`, `src/analysis/inlink-counts.test.ts`, `src/analysis/index.test.ts`

**Interfaces:**
- Produces:

```ts
export interface AnalysisContext { store: Store; sessionId: number; progress: (pct: number) => void; }
export interface Analysis { id: string; label: string; run(ctx: AnalysisContext): Promise<void>; }
export const ANALYSES: readonly Analysis[];   // [redirectChains, inlinkCounts]
export interface AnalysisProgress { index: number; total: number; label: string; pct: number }
export function runAnalyses(store: Store, sessionId: number, onProgress: (p: AnalysisProgress) => void,
  analyses?: readonly Analysis[]): Promise<void>;   // flushes buffer first; sets analysisStatus 'running'→'done' (+completedAt) or 'failed'
export interface RedirectChain { startUrl: string; finalUrl: string | null; hops: number; hopUrls: string[];
  finalStatusCode: number | null; isLoop: boolean; hasTemporary: boolean }
export function getChainFor(store: Store, sessionId: number, url: string): RedirectChain | undefined; // chain containing url
```

**Redirect chains algorithm:**
1. Load `(url_id, redirect_url_id, redirect_type, status_code)` for redirect rows into Maps, in 5,000-row batches. Yield `await new Promise(setImmediate)` between batches.
2. **Starts:** redirect rows whose `url_id` is not any row's `redirect_url_id`. Follow `redirect_url_id` with a visited set until one of:
   - a non-redirect page: final = that page
   - a URL with no page row: final = that url, `finalStatusCode null`
   - a revisit: `isLoop true`
3. Afterwards, every redirect row not visited is part of a pure cycle. Emit one chain per cycle starting at its lowest `seq`, with `isLoop true`.
4. `hasTemporary` = any hop type in `302, 303, 307, meta-refresh`.
5. Delete then insert `redirect_chains` for the session.

**Inlink counts:** one `UPDATE pages SET inlinks_count=…, unique_inlinks_count=… FROM (SELECT to_url_id, count(*), count(distinct from_url_id) FROM links WHERE session_id=? AND type='hyperlink' GROUP BY to_url_id)`. Pages with no inlinks are set to 0.

**When it runs:**
- Automatically after a natural finish.
- With `a` when the session is paused, stopped, finished or opened read-only. `a` is ignored while crawling unpaused.
- The status bar shows `Analyzing: <label> (<index>/<total>) <pct>%`.
- The table refreshes (`dataVersion++`) when done.

- [ ] **Step 1: Write failing tests**
  - Redirect chains (seeded db):
    - `A→B→C(200)` gives one chain with hops 2, final C, status 200, not loop.
    - `A→B(302)→C` gives `hasTemporary true`.
    - `D→E(404)` gives final status 404.
    - `F→(uncrawled G)` gives final G with `finalStatusCode null`.
    - **Review Focus 1:** a pure cycle `X→Y→X` gives one chain, `isLoop true`, starting at the lower seq.
    - `S→X` gives a start chain `isLoop true` (enters the cycle) and **no** extra pure-cycle chain.
    - Running twice leaves the same row count.
    - `getChainFor(B)` returns the `A→B→C` chain.
  - Inlink counts: `/a` linked twice from `/` and once from `/b` gives `inlinksCount 3`, `uniqueInlinksCount 2`. A page with no inlinks gets 0. Canonical edges are not counted.
  - `runAnalyses`: progress is called with index 1 then 2 and `total 2`. A throwing analysis sets `analysisStatus 'failed'` and rethrows.
  - Engine: the fixture crawl ends with `analysisStatus 'done'` and `redirect_chains` populated before `onCrawlComplete` fires.
- [ ] **Step 2:** Run `pnpm test src/analysis`. Expected: FAIL.
- [ ] **Step 3: Implement**, plus the UI wiring, columns, CSV columns, README ("Redirects", "Links", "Analysis", updated CSV column list) and roadmap updates.
- [ ] **Step 4:** Run `pnpm test`, the gates, and a manual check:
  - Crawl a real site with redirects (for example `pnpm dev http://github.com --db /tmp/t.db` with max pages 30).
  - Redirect rows appear, `a` re-runs analysis, the detail view shows the chain and inlinks, and the CSV has the new columns.
- [ ] **Step 5: Commit** `feat(analysis): add post-crawl analysis with redirect chains and inlink counts (F5)`.

## Spike outcome

Verified by `src/crawler/http-client.test.ts` (real `CheerioCrawler`, fixture site, crawlee 4.0.0, impit 0.14.10).

- **Inner client:** the default `ImpitHttpClient` (`@crawlee/impit-client` 4.0.0, now a direct dependency) works. `FetchHttpClient` was not needed and was not tried; it is not importable anyway without adding `@crawlee/http-client` as a dependency.
- **`redirect: 'manual'`:** honored. crawlee's `BaseHttpClient.sendRequest` always calls impit with `followRedirects: false` and does the following itself; with `request.redirect === 'manual'` it returns the 3xx as is (status, `Location`, headers and body intact, not an `opaqueredirect`). `/old` 301 reached the handler and `/new` was never requested.
- **Synthetic `Response`:** passes crawlee's parse path. An empty `text/html` body with the original status parses to an empty document and `requestHandler` runs for 3xx, 404 PDF, 403, 429 and 500 (with `blockedStatusCodes: []` and `ignoreHttpErrorStatusCodes` 500–599 + 429). Content-type fallback (`additionalMimeTypes`) was not needed. A 2 MB PDF body was not fully sent (`writableFinished === false`). Statuses 101/204/205/304 get a `null` body (a `Response` can't be built with one).
- **`url` / `loadedUrl`:** a constructed `Response` has `url ''`, so the shim uses a local `ResponseWithUrl` subclass (same as crawlee's, which lives in the non-direct `@crawlee/http-client`). `request.loadedUrl` equals the requested URL for the 3xx.
- **Cookies from a 3xx:** `BaseHttpClient` stores every response's `Set-Cookie` (3xx included) in the cookie jar crawlee passes (the session's jar), and crawlee stores them again from the shimmed response (headers are kept). **But** crawlee's default `SessionPool` (max 1000, random) hands each request a new session, so `/check` went out without the cookie. With `sessionPool: new SessionPool({ maxPoolSize: 1 })` on the crawler, `/check` sent `cookie: a=1`. With the crawler's in-memory `Configuration`, this writes nothing to `./storage` (a `SessionPool` used outside a crawler does).
- **User-agent / robots.txt:** crawlee fetches robots.txt through the crawler's `httpClient` (`RobotsTxtFile.find`), outside `preNavigationHooks`, so it went out with impit's browser UA. `new ManualRedirectHttpClient(undefined, { userAgent })` forces `user-agent` on every request, robots.txt included. A pre-navigation-hook UA also arrives unchanged when no override is set.
- **robots.txt is passed through:** the robots.txt fetch must not be shimmed (its `text/plain` body would be emptied and every URL allowed) or manual-redirect (a 301 robots.txt makes `RobotsTxtFile` throw and crawlee then allows everything). The client recognizes crawlee's robots fetch as "no `cookieJar` in options and path `/robots.txt` with no query" (page requests always carry a `cookieJar`) and only forces the UA on it. Both cases are tested.
- **Client hints:** yes, impit's Chrome profiles add `sec-ch-ua`, `sec-ch-ua-mobile` and `sec-ch-ua-platform` naming Chrome even when `user-agent` is overridden (Firefox profiles send none; the profile is picked randomly per session fingerprint). Setting those headers to `''` on the request makes impit drop them (nothing is sent, not an empty header; undocumented impit behavior, covered by a test). The client does this whenever a UA override is set. `sec-fetch-*`, `accept` and the TLS fingerprint still come from the browser profile.
- **For Task 4:**
  - Pass `httpClient: new ManualRedirectHttpClient(undefined, { userAgent: options.userAgent })`; the hook's `user-agent` header then becomes redundant.
  - Pass `sessionPool: new SessionPool({ maxPoolSize: 1 })` or cookies from a 3xx won't reach the redirect target.
  - Read the content type with `originalContentType(response)`, never `content-type` (always `text/html` after the shim). `content-length` is kept as the server sent it.
  - 429: crawlee calls `requestManager.recordPacingSignal` first; `SqliteRequestManager` returns `false`, so the 429 reaches the handler (crawlee logs a one-time warning). Don't set `sameDomainDelaySecs` or a throttling request manager, or crawlee throws `RequestThrottledError` instead.
  - crawlee's robots fetch doesn't pass `ignoreTlsErrors`, so robots.txt on a host with a broken certificate should fail, and crawlee then treats it as "allow all" (logs a warning). Read from the code, not tested; not changed here.
