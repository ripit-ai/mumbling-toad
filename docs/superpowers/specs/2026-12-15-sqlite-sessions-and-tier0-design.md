# SQLite crawl sessions, engine restructure, and Tier 0 foundations

Date: 2026-12-15
Status: draft for approval
Roadmap references: [screaming-frog-feature-roadmap.md](../../screaming-frog-feature-roadmap.md) F1–F5, F25 (disk storage), part of F21 (reopen/continue crawls)

## 1. Intent

MumblingToad keeps every crawled page in memory, in a React state array and in the engine. Crawls of very large sites run out of memory. A crawl can't be kept, reopened or continued. Several things in the app are also wrong today (see the roadmap's "Known gaps"):

- Options that do nothing (depth, robots.txt, User-Agent).
- Redirects hidden behind the final response.
- 5xx responses that never become rows.
- No record of which page links to which.

This work does two things, in order:

1. **Part A: storage and structure.** Crawl data goes in a SQLite file the user can point at, organized into **sessions**. Sessions can be opened, resumed and restarted. The engine is split into small, testable pieces: extractors, a store, a queue and analyses. This is "route 3" from the design conversation: restructure first, then build features on top.
2. **Part B: Tier 0 features on the new structure.**
   - F1: apply depth, robots.txt and User-Agent.
   - F2: include/exclude patterns.
   - F3: a row for every redirect hop, plus 5xx and network-error rows.
   - F4: link graph.
   - F5: a post-crawl analysis phase.

**Why now:** the user wants MumblingToad usable on very large sites. They want every later roadmap feature (the issues view, sitemaps, comparing crawls) to build on correct data in a durable store, not on an in-memory array.

## 2. Goals, non-goals, anti-goals

### Goals

- Every crawl is a session stored in a SQLite file. `--db <path>` picks the file. Without it, a default file in the user data folder is used.
- **Sessions per file:** a file holds many sessions. Starting the app creates a new session by default. Existing sessions are opened only on request: resume, restart, view or delete.
- **Resuming:** an interrupted crawl (quit, crash, kill, power loss) continues from its saved queue. Pages are not crawled twice and the queue is not rebuilt.
- **Memory:** memory use stays flat as crawl size grows. Neither the engine nor the UI holds all pages in memory.
- **Same features as today:** everything the app does today still works on the new storage:
  - live table, follow mode, column scrolling
  - page detail view
  - stats sidebar
  - pause/resume
  - console panel and mouse
  - CSV/JSON export
  - debug log
- **Behavior from F1–F5:**
  - Depth, robots.txt and User-Agent are applied.
  - Include/exclude patterns are supported.
  - Each redirect hop is its own row, Screaming Frog style: `/old` is a 301 row with "Redirects to `/new`", and `/new` is its own row.
  - 5xx responses and network failures become rows.
  - Every link is stored with source, target, anchor text and rel.
  - An analysis step runs after the crawl and on demand. Its first analyses are redirect chains and inlink counts.

### Non-goals (this project)

- Issues view (F6), filters/search (F16), sitemaps (F18), list mode (F19), headless CLI mode (F20).
- Session comparison UI (rest of F21). The schema must make it possible (all data keyed by session), but no comparison feature is built.
- JS rendering, other database engines, servers, or network storage.
- Checking external links. External links are recorded as edges but not fetched.
- JSON config file (F33).

### Anti-goals (failure even if it "works")

- **Losing or corrupting a session** on crash, kill or power loss. The worst acceptable result is a few in-flight pages crawled again on resume.
- **Silently crawling outside the rules on resume or restart.** A resumed session must use its saved scope rules (start URL, depth, robots.txt, UA, include/exclude), not whatever is in the Options screen today.
- **A UI that gets slower as the crawl grows.** Table scrolling, follow mode and the stats sidebar must stay responsive at 500,000+ pages.
- **Writing into the current working directory or `./storage`** unless the user asked for it (`--db ./x.db`, exports).
- **A new native dependency.** `node:sqlite` is built in. Nothing new needs pnpm build approval.
- **Two processes writing to the same session at once.**

## 3. Constraints

- **Runtime:** Node `^26.15.0`, pnpm 12 (devEngines), ESM, TypeScript, Ink 6 / React 19, crawlee 4.0.0, vitest, tsup.
- **SQLite:** use `node:sqlite` (`DatabaseSync`, SQLite 3.54.1 on this machine). It is synchronous, so writes must be batched in transactions to avoid blocking the render loop. It works today without an experimental warning.
- **Custom queue:** crawlee 4 has no SQLite storage. The crawler accepts `requestManager: IRequestManager` (verified in `@crawlee/basic` 4.0.0 types). That interface is about 12 methods:
  - `fetchNextRequest`, `markRequestAsHandled`, `reclaimRequest`
  - `addRequest`, `addRequestsBatched`
  - `getTotalCount`, `getPendingCount`, `getHandledCount`
  - `checkReadiness`, `[Symbol.asyncIterator]`, `recordPacingSignal`
  - optional `purge`, `setExpectedRequestProcessingTime`, `extendRequestProcessingTime`, `toTandem`
- **Redirects:** crawlee's HTTP crawler always calls `httpClient.sendRequest()` with redirect mode `follow` and has no option to change it. `BaseHttpClient.sendRequest` honors `redirect: 'manual'` and returns the 3xx with status, headers and body. The crawler accepts a custom `httpClient`.
- **Error statuses:** crawlee throws on status ≥ 500 (`isErrorStatusCode`), retries, then calls `failedRequestHandler`. Non-HTML content types throw before the body is read (`#abortDownloadOfBody`). This is why a 404 PDF is recorded today as status 200: a known bug this project fixes.
- **Depth:** the context `addRequests` helper sets `crawlDepth = parent + 1`. `maxCrawlDepth` is enforced inside `addRequests`. `onSkippedRequest` reasons are `'robotsTxt' | 'limit' | 'enqueueLimit' | 'filters' | 'transform' | 'redirect' | 'depth' | 'manual'`.
- **Queueing extracted URLs:** a context `enqueueUrls(urls, { include, exclude, strategy })` helper exists. It takes our own extracted URL list and still applies strategy, include/exclude, depth and robots.txt.
- **Engine tests:** the engine has no tests today. Extractors, export, utils and UI helpers do (170 tests).

## 4. Approaches considered

1. **Add the features to the existing engine.** Fastest to start. Mixes redirect, link and analysis logic into a 290-line untested file, and testing needs real crawls. Rejected.
2. **Small new modules around the engine, in-memory storage.** Testable and incremental, but leaves storage in memory. Large sites still fail, and resume is impossible.
3. **Restructure first, with SQLite sessions (chosen).** Build the store, queue, extractor pipeline and analysis framework, then F1–F5 on top. The cleanest end state, and the only option that meets the scale and resume goals. It costs more upfront and touches every layer (engine, app state, table, export).

The user chose 3, adding that SQLite is needed for very large sites. They required an arbitrary database path, load and continue, and many sessions per file. They decided:

- SQLite file at a path only: no Postgres, no external servers.
- Many crawls per file. Each crawl is a **session**. A new crawl is the default. Resume or restart happens only when you explicitly open an existing session.
- Redirects as one row per hop (Screaming Frog's main-table behavior). Chain views are built from those rows.
- Proposals they accepted:
  - **Flags:** `--db`, `--sessions`, `--resume <id>`, `--restart <id>`, `--delete-session <id>`.
  - **Sessions screen:** reachable from the URL prompt.
  - **Default file:** under the user data folder, so every crawl is kept.
  - **Restart:** keeps the session id and settings and clears its data.
  - **Finished sessions:** open read-only, for browsing and export.
  - **Table:** loads rows from the file as you scroll.
  - **Option changes:** apply to the next crawl, not the running one.

## 5. Design

### 5.1 Module layout

```
src/
  storage/
    db.ts              open file, pragmas, migrations, default path resolution
    schema.ts          migration list (SQL strings), schema version
    sessions.ts        create/list/get/update/delete sessions, locking/heartbeat
    pages.ts           insert/update/query page rows, windowed reads for the table
    links.ts           insert/query edges (inlinks/outlinks)
    urls.ts            URL interning (url text -> id per session)
    stats.ts           aggregate queries that rebuild CrawlStats from the db
    write-buffer.ts    batches writes, flushes in one transaction on a timer/size
  crawler/
    engine.ts          orchestration only: build crawler, run, pause/resume/stop
    request-manager.ts SQLite-backed IRequestManager (the crawl queue)
    http-client.ts     wrapper client: manual redirects + response shim (5.6)
    extractors/
      index.ts         Extractor interface + pipeline runner
      title.ts, meta-description.ts, headings.ts, word-count.ts,
      canonical.ts, directives.ts, meta-refresh.ts, links.ts
    indexability.ts    derives indexability reasons from extracted fields + status
    scope.ts           builds include/exclude/strategy options from CrawlOptions
    types.ts
    tui-logger.ts
  analysis/
    index.ts           Analysis interface, runner, progress reporting
    redirect-chains.ts
    inlink-counts.ts
  sessions/            (UI) session list screen
```

The file names are guidance. The builder may merge small files. The boundaries are the requirement:

- Storage never imports crawlee.
- Extractors and analyses are pure or database-only, and unit-testable.
- The engine is the only piece that knows about all of them.

### 5.2 Database file and location

- **Choosing the file:** `--db <path>` opens or creates that file and any missing parent folders.
- **Default file:**
  - Linux: `$XDG_DATA_HOME/mumbling-toad/crawls.db` (falling back to `~/.local/share/mumbling-toad/crawls.db`)
  - macOS: `~/Library/Application Support/mumbling-toad/crawls.db`
  - Windows: `%LOCALAPPDATA%\mumbling-toad\crawls.db`
  - This is a small built-in helper with no dependency. *(Builder's call: exact helper shape.)*
- **Pragmas on open:**
  - `journal_mode=WAL`
  - `synchronous=NORMAL`
  - `foreign_keys=ON`
  - `busy_timeout=5000`
  - `temp_store=MEMORY`
- **Schema version:** kept in `PRAGMA user_version`.
  - On open, migrations run in one transaction up to the current version.
  - A file with a newer version than the app understands is refused with a clear message.
  - A file that isn't a SQLite database, or has foreign tables and no version, is refused rather than modified.
- **The status bar shows the db path** (shortened) and the session id.

### 5.3 Schema (version 1)

The column list is the requirement. Exact types and index names are the builder's call. Every table except `sessions` has `session_id` as the leading key, with `ON DELETE CASCADE` from `sessions`.

**`sessions`**
- `id` INTEGER PK
- `start_url` TEXT
- `options_json` TEXT: the full `CrawlOptions` used. These are the session's scope rules.
- `scope_host` TEXT NULL: the crawl host after any start-URL redirect (5.5a)
- `status` TEXT: `running` | `paused` | `interrupted` | `stopped` | `finished`
- `created_at`, `started_at`, `ended_at`, `updated_at`: ms epoch
- `app_version`, `crawlee_version` TEXT
- `owner_pid` INTEGER NULL, `heartbeat_at` INTEGER NULL: the lock (5.4)
- `stats_json` TEXT: the last-known `CrawlStats` snapshot, for fast listing
- `paused_duration_ms` INTEGER
- `analysis_status` TEXT NULL, `analysis_completed_at` INTEGER NULL

**`urls`** (URL interning, which keeps edges small)
- `session_id`, `id` INTEGER, `url` TEXT
- UNIQUE(`session_id`, `url`)

**`pages`**: one row per fetched URL, including redirect hops, error and blocked rows
- `session_id`, `url_id`, `seq` INTEGER: crawl order, the table's default sort and window key
- `final_url_id`
- `status_code` INTEGER NULL: null for blocked or no response
- `fetch_status` TEXT: `ok` | `redirect` | `http-error` | `network-error` | `blocked-robots` | `non-html`
- `error_message` TEXT NULL
- `content_type` TEXT
- `response_time_ms` INTEGER
- `crawl_depth` INTEGER
- `title`, `meta_description`, `h1` TEXT
- `word_count` INTEGER
- `canonical` TEXT
- `meta_robots`, `x_robots_tag` TEXT
- `is_indexable` INTEGER
- `indexability_reasons_json` TEXT: a list. The UI shows the first reason as today, and the detail view shows all of them.
- `redirect_url_id` INTEGER NULL
- `redirect_type` TEXT NULL: `301` | `302` | `303` | `307` | `308` | `meta-refresh`
- `inlinks_count`, `unique_inlinks_count`, `outlinks_count` INTEGER NULL: filled by analysis and the link extractor
- `crawled_at` INTEGER
- UNIQUE(`session_id`, `url_id`); index (`session_id`, `seq`)

**`links`**: one row per link occurrence on a page
- `session_id`, `from_url_id`, `to_url_id`
- `type` TEXT: `hyperlink` | `canonical` | `redirect` | `meta-refresh`. Image and hreflang types come later.
- `anchor` TEXT, `rel` TEXT, `nofollow` INTEGER
- `is_internal` INTEGER
- `position` INTEGER: order on the page
- indexes (`session_id`, `to_url_id`) and (`session_id`, `from_url_id`)

**`queue`**: the persisted crawl frontier
- `session_id`, `id` INTEGER: insertion order, so the queue is FIFO
- `unique_key` TEXT, `url` TEXT
- `request_json` TEXT: serialized crawlee `Request`, including `userData`, `crawlDepth` and `retryCount`
- `state` TEXT: `pending` | `in-progress` | `handled`
- `locked_until` INTEGER NULL
- `handled_at` INTEGER NULL
- UNIQUE(`session_id`, `unique_key`); index (`session_id`, `state`, `id`)

**`redirect_chains`**: output of the redirect-chain analysis, rebuilt on each run
- `session_id`, `start_url_id`, `final_url_id`
- `hops` INTEGER, `hop_url_ids_json` TEXT
- `final_status_code` INTEGER NULL
- `is_loop` INTEGER
- `has_temporary` INTEGER

### 5.4 Sessions: lifecycle, locking, CLI and UI

**Lifecycle:**
- **New session:** a `sessions` row is created when a crawl starts, not when the app opens, so cancelled prompts leave nothing behind. Status: `running`.
- **Pausing:** status becomes `paused` while paused. Pausing is in-process only, and the lock is still held.
- **Natural completion:** `finished`. The analysis phase runs, then `ended_at` is set.
- **User stop (`q` / Ctrl+C) during a crawl:** `stopped`. Writes are flushed before exit, and in-progress queue rows go back to `pending`, so `stopped` sessions can be resumed.
- **Crash or kill:** the row stays `running` with a stale heartbeat. Anything that lists or opens sessions treats `running` or `paused` with a heartbeat older than 30 s, or a dead `owner_pid`, as **`interrupted`**, and writes that status.

**Lock:**
- While crawling, the engine sets `owner_pid` and updates `heartbeat_at` every 5 s.
- Resume and restart refuse a session with a live, fresh lock ("session N is being crawled by process P").
- New sessions in the same file are fine while another process crawls a different session. WAL plus `busy_timeout` handles concurrent writers. One writer per session is the requirement.

**CLI** (meow flags):

```
mumbling-toad [url]                    new session in the default db (prompt if no url)
mumbling-toad --db ./client.db [url]   new session in ./client.db
mumbling-toad --db ./client.db --sessions          print session list and exit
mumbling-toad --db ./client.db --resume 3          continue session 3
mumbling-toad --db ./client.db --restart 3         clear session 3's data, crawl again
mumbling-toad --db ./client.db --open 3            view session 3 read-only (browse/export)
mumbling-toad --db ./client.db --delete-session 3  delete session 3 (asks y/N unless --yes)
```

- **`--sessions` output columns:** id, status, start URL, started, ended, pages, queued. Plain text, aligned.
- **`--resume` / `--restart` on a `finished` session:**
  - `--restart` is allowed.
  - `--resume` is allowed, so the user can raise max pages and keep going. If the queue has nothing pending, it says so and opens the session read-only.
- **Conflicting flags** (for example `--resume` with a positional URL) exit with a clear error.

**Options on resume and restart:**
- The session's stored `options_json` is used.
- Scope options are locked: depth, robots.txt, UA, robots.txt UA token, include/exclude, scope host. Start URL is fixed too.
- Max pages, concurrency and request delay may be changed in a pre-resume Options step. They're saved back to `options_json`.
- *My call:* changing scope mid-session would make the data inconsistent, and the anti-goals forbid silent scope changes.

**Sessions screen (TUI):**
- Opened from the URL prompt with **Ctrl+S**, next to the existing Ctrl+O for Options. *(My call, following the prompt's existing Ctrl+key pattern, since plain letters type into the URL field.)*
- Shows the same columns as `--sessions`, with arrow-key selection.
- Actions: `r` resume, `R` restart (confirm), `v` view (read-only), `d` delete (confirm), Esc back.

**Options screen during a crawl:**
- Opens **read-only** with a note: "Changes apply to the next session."
- This fixes the known bug where closing Options mid-crawl restarted the crawl.
- From the prompt (before a crawl), Options is editable as today. The values become the defaults for the new session. They're kept in memory only, not persisted across app runs (F33 covers that later).

### 5.5 Engine, queue, and write path

**Engine:**
- `CrawlEngine` takes `{ store, sessionId, options, callbacks }`. It no longer keeps a `pages` array.
- `onCrawlComplete` no longer receives pages.
- `onPageCrawled` is replaced by a lightweight `onPagesWritten(count, lastSeq)` signal, so the UI knows to refresh its window.

**Queue (`request-manager.ts`):**
- Implements `IRequestManager` on the `queue` table.
- **Deduplication:** by `unique_key`, using crawlee's own `Request.uniqueKey` computation. Same behavior as today's in-memory queue.
- **`fetchNextRequest`:** takes the lowest-id `pending` row, or an `in-progress` row whose `locked_until` has expired. It marks the row `in-progress` with `locked_until = now + expected processing time`.
- **`markRequestAsHandled`:** sets the row `handled`. **This happens in the same transaction as the page row insert** (via the write buffer), so a crash can't leave a page without a handled queue row, or the reverse.
- **`reclaimRequest`:** sets the row back to `pending` and stores the updated `request_json` (retry count).
- **On resume:** every `in-progress` row is reset to `pending` before the crawl starts.
- **`recordPacingSignal`:** returns `false` (not supported).
- **`checkReadiness`:** returns `finished` when nothing is pending or in progress, and `ready` otherwise.
- **Optional methods:** implemented where cheap.
- *Builder verifies* with a test whether crawlee 4 calls anything beyond the interface, such as `getInfo`, and how it handles `forefront`. Support `forefront` by ordering on a priority column if crawlee uses it for retries.

**Interaction with crawlee:**
- `maxRequestsPerCrawl` counts requests handled **in this run**. On resume, the engine passes `maxPages - already handled pages` so the session total respects max pages.
- crawlee's own `Configuration({ persistStorage: false })` stays. Its internal key-value store and statistics stay in memory, and the queue is the only crawlee storage we replace.

**Write buffer:**
- Page rows, URL interning, links and queue state changes go through one buffer.
- It flushes in a single `BEGIN IMMEDIATE … COMMIT` every 250 ms, or at 500 queued operations, whichever comes first, and on pause, stop and exit.
- **Reads always flush first:** before table window reads that need fresh rows, the UI calls `flush()`. Simplest rule: every read API flushes the buffer before querying. *(Builder's call how.)*
- **URL interning** uses an in-memory LRU of url → id (for example 50,000 entries) in front of `INSERT OR IGNORE` + `SELECT`.

**Stats:**
- Live counters stay in memory during the crawl, as today.
- Every 5 s, and on stop, the counters are persisted to `sessions.stats_json`.
- On opening an existing session (resume, view), `stats.ts` rebuilds `CrawlStats` from the database with aggregate queries:
  - counts by status class and content type
  - indexable counts
  - average response time
  - errors as count of `fetch_status in ('http-error','network-error')`
- `pagesInQueue` comes from the queue table.

**Response time fix (F31 bug):**
- The timer starts **after** the request-delay sleep in the pre-navigation hook, so `response_time_ms` no longer includes the configured delay.

### 5.5a URL identity, scope host, and what counts as a page (my calls, after review)

**URL identity.** A URL is identified by its exact text after minimal normalization:
- lowercase the scheme and host
- drop the default port and the fragment
- keep the trailing slash, query order and `utm_*` parameters

This matches Screaming Frog, which treats `/a` and `/a/` as different URLs.
- **Queue:** every request the engine adds sets `uniqueKey` to this normalized URL, overriding crawlee's default `normalizeUrl`. crawlee's default drops trailing slashes and `utm_*` and sorts the query. With it, the most common redirect (`/a` → `/a/`) would dedupe its own target and the chain would stop at the 301.
- **`urls.url`:** stores the same normalized text, so links, pages, redirects and the queue all agree on `url_id`.
- **Location:** one `canonicalizeUrl()` in `src/utils.ts`, used everywhere, with tests.

**Scope host.**
- **Start URL redirects:** if the start URL redirects, the crawl adopts the final host and scheme of that chain as its scope. For example, `example.com` → `https://www.example.com/` makes `www.example.com` the crawl host. This mirrors today's behavior, where the redirect was followed silently. The redirect hops are still recorded as rows.
- **Storage:** the adopted host is stored in `sessions.scope_host`, a new column, so resume uses it.
- **What counts as internal:** links are internal when their host equals `scope_host` or the start URL's host. Both are crawled.
- **Other subdomains:** external, as today, until an "all subdomains" option exists.

**Status codes crawlee treats as "blocked".**
- crawlee 4 treats 401, 403 and 429 as session-blocked by default: it throws, retries, then calls `failedRequestHandler`. Set `blockedStatusCodes: []`. 401 and 403 then become normal `http-error` rows with their status.
- **429:** retried by the handler, like 5xx: up to `maxRequestRetries`, waiting `Retry-After` (capped at 60 s) or 10 s if absent, then recorded as an `http-error` row. Adaptive slowing of the whole crawl is F30 (auto throttle) and out of scope.
- **Response shim:** also covers 429 (5.6).

**What counts as a page.**
- **Pages crawled and Max Pages:** count **fetched rows**, every row where a request was made: `ok`, `redirect`, `http-error`, `non-html` and `network-error`. Robots-blocked rows were never requested and don't count. This matches crawlee's `maxRequestsPerCrawl`, which counts requests, including redirect hops. It also matches Screaming Frog's crawl limit, which counts URLs crawled.
- **Resume budget:** `maxPages - (count of pages rows where fetch_status != 'blocked-robots')`.
- **Stats rebuilt from the database:** use the same definition for `pagesCrawled`. Average response time covers rows with a response (excludes `network-error` and `blocked-robots`). Indexable and non-indexable counts cover fetched rows.
- **Sidebar:** gains a "Blocked by robots.txt" count.

### 5.6 HTTP client wrapper (redirects and response shim)

`http-client.ts` wraps the default crawlee 4 client (impit) behind `IHttpClient`. It's passed as `httpClient` to `CheerioCrawler`. For each `sendRequest(request, options)`, it:

1. **Re-issues the request with `redirect: 'manual'`**, so 3xx responses come back with status, `Location` and headers intact.
2. **Applies the response shim** to keep crawlee from throwing before our handler sees the response. If the response is a 3xx, a 429, has status ≥ 500, or its content type isn't HTML/XHTML, the wrapper:
   - cancels the original body (no download of PDFs or images)
   - returns a new `Response` with the **same status and headers**
   - adds `x-mumbling-toad-content-type: <original content-type>` (only when the content type was changed)
   - sets `content-type: text/html`
   - uses an empty body

   The crawler then parses an empty document and calls `requestHandler`. The handler reads the original content type from the shim header.
3. **Sets `ignoreHttpErrorStatusCodes`** on the crawler for 500–599, so 5xx statuses reach `requestHandler` and aren't thrown. Retries for 5xx are done by the handler (5.7).

*Builder verifies early (spike-sized first task of F3):*
- that impit honors `redirect: 'manual'` through `BaseHttpClient`
- that a synthetic `Response` passes crawlee's parse path
- that the session cookie jar still records `Set-Cookie` from 3xx responses

If the shim approach fails, the fallback is to skip the shim for content type and instead add the original content type to `additionalMimeTypes`. Either way, the requirement is: correct status and content type for every row, and no body download for non-HTML.

**Crawler options used:**
- `ignoreTlsErrors: true` (kept)
- `maxCrawlDepth`
- `respectRobotsTxtFile`
- `requestManager`
- `httpClient`
- `onSkippedRequest`
- `maxRequestRetries: 2`

### 5.7 Request handler flow

For each response (pseudocode):

```
startTime set after the delay; responseTimeMs measured to response arrival
originalType = header x-mumbling-toad-content-type ?? content-type
if status in 300..399:
    target = resolve(Location, request.url)
    row: fetch_status=redirect, redirect_url=target, redirect_type=String(status)
    edge: from=request.url to=target type=redirect
    if inScope(target): enqueueUrls([target]) (depth +1, robots, include/exclude apply)
elif status >= 500 or status == 429:
    if request.retryCount < maxRequestRetries: throw RetryableError  (crawlee retries)
    row: fetch_status=http-error, no extraction
elif not HTML(originalType):
    row: fetch_status=non-html (status as returned, 4xx included)
else (HTML, 2xx or 4xx):
    fields = runExtractors($, response, request)   // title, meta, h1, words, canonical, directives, meta-refresh, links
    reasons = deriveIndexability(fields, status, url)
    row: fetch_status = status>=400 ? http-error : ok
    if fields.metaRefresh: row.redirect_type=meta-refresh, redirect_url=target; edge type=meta-refresh; enqueue target
    edges: every link from links extractor (+ canonical edge)
    enqueueUrls(internal hyperlink targets, scope options)   // nofollow links still enqueued, like Screaming Frog's default
write row + edges + queue-handled in one buffered transaction
```

**Other paths:**
- **`failedRequestHandler`** (network errors, timeouts, DNS, TLS if ever enabled, retries exhausted): records a row with `status_code NULL`, `fetch_status=network-error` and `error_message`. It increments `errors`.
- **`onSkippedRequest({ url, reason })`:**
  - `robotsTxt`: records a row with `fetch_status=blocked-robots` and `status_code NULL`. Screaming Frog shows these as "Blocked by robots.txt".
  - `depth`, `filters`: not recorded as rows. Optionally counted in stats as "skipped", which is the builder's call.
  - `limit`: ends the crawl as today.

### 5.8 Extractor pipeline

```ts
interface ExtractContext { $: CheerioAPI; response: Response; url: string; finalUrl: string; }
interface Extractor<T extends object> { id: string; extract(ctx: ExtractContext): T; }
```

- **Composition:** `runExtractors` merges the results of a static list. Each extractor returns only its own fields.
- **Indexability:** `deriveIndexability` is separate and takes the merged fields plus status. It returns the **list** of reasons:
  - noindex meta
  - X-Robots-Tag noindex
  - canonical mismatch
  - HTTP 4xx/5xx
  - redirect
  - blocked by robots

  The first reason in the list keeps today's priority order.
- **Migration of today's logic:** `extractSeoData`'s logic moves into these modules. **The existing `extractor.test.ts` cases must still pass**, adapted to the new API, before any new behavior is added. That's the safety net for the refactor.
- **Links extractor (F4):**
  - reads `a[href]` and `link[rel=canonical]`
  - resolves against the `<base href>` or the final URL
  - drops `javascript:`, `mailto:`, `tel:` and fragment-only hrefs
  - strips fragments
  - records anchor text (whitespace-collapsed, max 500 chars), `rel`, `nofollow`, internal/external (same hostname as start URL) and position
- **Meta refresh extractor (F3):** parses `<meta http-equiv="refresh" content="N; url=...">`.

### 5.9 Scope (F1, F2)

**F1 options:**
- **Depth:** `maxCrawlDepth = options.maxDepth`. Uses crawlee semantics: 0 = start URL only, and redirect targets count as one level deeper. The Options label reads "Crawl Depth (0 = start page only)".
- **robots.txt:** `respectRobotsTxtFile: options.respectRobotsTxt ? { userAgent: options.robotsUserAgent } : false`.
  - *My call, after review:* robots-parser matches only the first name in the user-agent string. For the Mozilla-style presets that name would be `mozilla`, so Googlebot rules would never apply.
  - `CrawlOptions` therefore gains a separate **`robotsUserAgent`** token, as Screaming Frog has. Options shows it as "robots.txt User-Agent".
  - Choosing a preset sets both the UA string and its token: MumblingToad → `MumblingToad`, Googlebot Smartphone/Desktop → `Googlebot`, Bingbot → `bingbot`, Chrome Desktop → `*`.
  - A custom UA keeps the current token, which can be edited.
  - The token is stored in `options_json` and locked on resume like the other scope options.
- **User-Agent:** a pre-navigation hook sets the `user-agent` request header to `options.userAgent`.
  - *Builder verifies* that impit's browser fingerprint does not override it. If it does, disable fingerprint UA for this crawler.
  - Options gets **UA presets**, cycled with ←/→ on the field: MumblingToad (default), Googlebot Smartphone, Googlebot Desktop, Bingbot, Chrome Desktop. Enter edits a custom string as today.

**F2 patterns:**
- `CrawlOptions` gains `include: string[]` and `exclude: string[]`. These are regex source strings, case-insensitive, matched against the full URL, like Screaming Frog.
- Invalid regexes are rejected in the Options editor with an inline error.
- **Applied to:** every `enqueueUrls` call (links, redirect targets, meta refresh) via `scope.ts`. **Not applied** to the start URL, which is always crawled, as in Screaming Frog.
- **Options UI:** two list fields, "Include patterns" and "Exclude patterns". Enter opens a small list editor: ↑↓ select, `a` add, Enter edit, `d` delete, Esc back. *(My call: comma-separated input would break on regexes containing commas.)*

### 5.10 Analysis phase (F5)

```ts
interface Analysis { id: string; label: string; run(store: Store, sessionId: number, progress: (pct: number) => void): void; }
```

- **Implementation:** analyses work on the database with SQL, not in-memory arrays, so they scale.
- **When it runs:** automatically after a natural finish, and on demand with **`a`** for a paused, stopped, finished or viewed session. A paused crawl stays paused during analysis.
- **Progress:** the status bar shows "Analyzing: Redirect chains (2/2)…".
- **Repeatable:** each run deletes and rebuilds the analysis's own output for the session.
- **Results:** `analysis_status` and `analysis_completed_at` are recorded on the session.
- **First analyses:**
  - **Redirect chains:** follows `pages.redirect_url_id` from every redirect row that is not itself the target of another redirect. It writes `redirect_chains` with hops, loop detection, final status and whether any hop is temporary (302, 303, 307, meta refresh).
  - **Inlink counts:** fills `pages.inlinks_count` (all hyperlink edges to the URL) and `unique_inlinks_count` (distinct source pages).
- **Non-blocking:** analyses must not block the UI for long. Run each analysis in chunks that yield between batches, or in a `worker_threads` worker with its own `DatabaseSync` connection. *(Builder's call; a worker is preferred if a single analysis exceeds about 100 ms on a 500k-page db.)*

### 5.11 UI changes

**Table:**
- Reads a **window** of rows from the store: `WHERE session_id=? ORDER BY seq LIMIT ? OFFSET ?`, or keyset on `seq`. It holds only the visible rows plus a small margin.
- The total row count comes from a count query, refreshed on `onPagesWritten`.
- **Follow mode** keeps showing the last page of rows.
- The scrollbar uses the total count.
- Column scrolling is unchanged.
- **New columns:**
  - "Redirect To", shown for redirect rows
  - "Depth"
  - "Inlinks", empty until analysis
- **Status column:** shows `blocked` for robots-blocked rows and `—` for network errors, with the error in the detail view.

**Page detail:**
- Loads the full row by url id.
- Adds: fetch status, all indexability reasons, redirect target and type, the redirect chain (if analysis ran) and crawl depth.
- **Two scrollable lists** below the fields: **Inlinks** (source URL, anchor, rel) and **Outlinks** (target URL, anchor, rel, internal/external), read from `links` with paging. Tab switches between fields, Inlinks and Outlinks.
- Enter on a link opens that URL's detail if it was crawled.

**Sidebar:** unchanged, fed by the same `CrawlStats` (rebuilt from the database when viewing).

**Status bar:** db path and session id; analysis progress; existing hints, plus `a Analyze` when the session isn't crawling.

**Export:**
- Streams from the database in pages of 5,000 rows, never loading all rows.
- **CSV columns:** today's 11, plus `canonical`, `fetchStatus`, `redirectUrl`, `redirectType`, `crawlDepth`, `inlinks`, `uniqueInlinks` and `indexabilityReasons` (joined with `; `).
- **JSON:** the same per-page fields plus stats, streamed, and session metadata (id, start URL, options, times).
- Export always targets the current session.
- *My call:* exporting links is not in Tier 0 (that's F17's "All Inlinks" export). The schema already allows it.

### 5.12 Testing

- **Storage:** `:memory:` or temp-file databases.
  - migrations
  - refusing newer or foreign files
  - session CRUD and cascade delete
  - URL interning
  - windowed page reads
  - stats rebuild
  - lock and stale-heartbeat detection
- **Request manager:**
  - FIFO order and deduplication
  - in-progress reclaim and lock expiry
  - resume resets `in-progress`
  - handled and page write atomicity
  - count methods
- **Extractors:** existing cases ported first, then the links and meta refresh extractors. `deriveIndexability` gets multi-reason cases.
- **Analyses:** fixture databases with chains, loops, a chain ending in 404, and inlink counts.
- **Engine integration tests:** a local `node:http` fixture site started in the test.
  - 301 → 302 → 200 chain; `/a` → `/a/` redirect crawls the target; start URL redirecting to another host; 401/403 rows; 429 with `Retry-After`; loop; redirect to 500; 500 with retries; 404 PDF; robots.txt disallow; depth limit; include/exclude; UA header seen by server; meta refresh
  - **Resume:** abort after N pages via `abort()` without flush, reopen, resume. Assert no duplicate page rows, total = full site, and depth preserved.
- **UI:** keep existing tests green. Add tests for the pure helpers introduced: window math, session list formatting, flag validation.
- **Gates:** `pnpm test`, `pnpm lint` and `tsc --noEmit` must not get worse than the baseline (18 existing tsc errors, 40 existing lint errors). New code adds zero.

## 6. Delivery order

**Part A (each step leaves the app working):**

1. Storage layer: schema, migrations, sessions, URLs, pages, write buffer, stats rebuild (tests only, not wired).
2. Extractor pipeline refactor plus `deriveIndexability` (behavior-preserving, existing tests ported).
3. SQLite request manager (tests).
4. Engine writes to store; app uses windowed table reads; export streams from db; in-memory `pages` arrays removed; response-time fix.
5. CLI flags, default db path, session lifecycle and locking, sessions screen, resume, restart, view, delete, read-only Options during crawl.

**Part B:**

6. F1: depth, robots.txt (with blocked rows), UA plus presets.
7. F2: include/exclude plus list editor.
8. F3: HTTP client wrapper spike, then redirect rows, meta refresh, 5xx/network-error rows, non-HTML status fix, "Redirect To" column.
9. F4: links extractor, links table writes, detail-view Inlinks/Outlinks, outlinks count.
10. F5: analysis framework, redirect chains, inlink counts, `a` key, status bar progress, new export columns.

Each step is one or more commits on a new branch `feat/sqlite-sessions-tier0`, created from `chore/deps-crawlee-v4`. README and the roadmap's "Known gaps" are updated in the steps that change them.

## 7. Left to the builder

- Exact SQL types, index names, and file and function names within the boundaries in 5.1.
- Default-path helper shape; LRU size; flush thresholds (within "fast enough that the UI shows a page within about half a second").
- Chunked analyses vs `worker_threads`.
- Whether depth and filter skips are counted in stats.
- Session list formatting details.
- Fallback for the response shim if the spike shows it doesn't work (requirements in 5.6 stand).

## 8. Risks

- **The custom `IRequestManager`** may rely on crawlee behaviors not visible in the interface (forefront, locking extension, `getInfo`). Mitigation: step 3 tests against a real `CheerioCrawler` run, not only unit tests.
- **The response shim and impit `redirect: 'manual'`** are not yet proven. Mitigation: a spike as the first task of step 8. Steps 1–7 don't depend on it.
- **Synchronous SQLite on the UI thread.** Mitigation: batched transactions, windowed reads, and analyses chunked or in a worker. Step 4 includes a 100k-page synthetic insert and scroll check.
- **Breadth of change in step 4** (engine plus app plus table plus export together). Mitigation: steps 1–3 land tested pieces first. Step 4 is the only big switch-over.
