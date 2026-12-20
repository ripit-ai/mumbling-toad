# List mode (F19) and headless mode (F20) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Crawl a given list of URLs without following links (list mode), and run crawls without the TUI with chosen exports and CI exit codes (headless mode).

**Architecture:** A list session is an ordinary session with `mode = 'list'`, its stored list seeding the queue; the engine branches on the mode for seeding, link queueing, redirect admission and sitemap discovery, and the analyses skip link-graph results. Headless mode is a runner driving `CrawlEngine` with its callbacks, writing progress to stderr and a summary to stdout; the CLI picks it with `--headless` or when stdout is not a TTY.

**Tech Stack:** TypeScript, node:sqlite, crawlee 4 (CheerioCrawler), Ink (TUI untouched by headless), meow, vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-list-headless-design.md`

## Global Constraints

- List limits: at most 1,000,000 URLs; one URL per line; `#` comment lines and blank lines skipped; http(s) only; duplicates by `canonicalizeUrl` dropped.
- `--list -` (stdin) only with headless.
- Exit codes: 0 finished; 1 usage error or failed crawl; 2 `--fail-on` matched; 130 interrupted.
- Export choice ids: `pages,issues,images,sitemaps,xml-sitemap,broken-links,redirects,issues-summary`.
- Progress line every 5,000 ms on stderr: `pages <n> · queued <n> · errors <n> · <n>/s` (numbers with `toLocaleString('en-US')`).
- List mode skips: link score, `arch-orphan`, `arch-single-inlink`, `canonical-unlinked`, `sitemap-orphan`.
- Tests run in the Linux copy via the `vt` helper; no live crawls.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A list whose URL redirects to another host, which redirects again, then 404s: every hop a row, the chain ends, no other request on the second host. (Task 3 test.)
2. Restart of a list session re-crawls the same list (the queue is purged on restart). (Task 3 test.)
3. A listed URL blocked by robots.txt on a non-start host is recorded as a blocked row. (Task 3 test.)
4. Ctrl-C in headless mode: session `stopped`, exit 130, resumable. (Task 6 test via the runner's abort signal.)
5. `--config` with an unknown key or wrong type is refused before any session is created. (Task 7 test.)

---

### Task 1: List storage

**Files:**
- Modify: `src/storage/schema.ts`, `src/storage/sessions.ts`, `src/storage/store.ts`, `src/storage/pages.ts` (`clearSessionInTransaction`: keep list_urls — a restart reuses the list), `src/sessions/lifecycle.ts`, `src/sessions/format.ts`
- Create: `src/storage/lists.ts`
- Test: `src/storage/lists.test.ts`, `src/storage/db.test.ts`, `src/sessions/format.test.ts`

**Interfaces:**
- Produces: `SessionRecord.mode: 'spider' | 'list'`, `SessionRecord.listSource: string | null`; `ListRepo` at `store.lists` with `add(sessionId: number, urls: readonly string[], startPosition: number): void`, `*iterate(sessionId: number, batchSize?: number): Generator<string[]>` (position order, batches), `count(sessionId: number): number`; `createListSession(store, urls: readonly string[], source: string, options: CrawlOptions): SessionRecord` (start URL = urls[0], writes the list in batches of 5,000 in one transaction; throws on an empty list); `formatSessionList(sessions, pageCounts, queued, listSizes?: Map<number, number>)`.

- [ ] Step 1: tests — migration 7 upgrade from 6 (columns `mode` default `'spider'`, `list_source`, table `list_urls`); `createListSession` stores mode/source/start URL and the list in order, `iterate` batches (`[[a,b],[c]]` with batchSize 2), `count` 3; deleting the session removes its list; a restart's clear keeps it; `formatSessionList` shows `list: urls.txt (3 URLs)` for a list session.
- [ ] Step 2: run, expect failures.
- [ ] Step 3: implement (migration 7: `ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'spider'; ALTER TABLE sessions ADD COLUMN list_source TEXT; CREATE TABLE list_urls (session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, position INTEGER NOT NULL, url TEXT NOT NULL, PRIMARY KEY (session_id, position)) WITHOUT ROWID;`).
- [ ] Step 4: run storage + sessions tests, expect pass.
- [ ] Step 5: commit `feat(storage): list sessions`.

### Task 2: Reading a URL list

**Files:**
- Create: `src/sessions/url-list.ts`, `src/sessions/url-list.test.ts`
- Modify: `src/crawler/sitemaps.ts` (`discoverSitemaps` accepts `roots?: string[]`: when given, robots.txt is not fetched and the roots are the queue)

**Interfaces:**
- Produces: `MAX_LIST_URLS = 1_000_000`; `interface UrlList { urls: string[]; invalid: number; duplicates: number; overLimit: number }`; `parseUrlList(text: string, max?: number): UrlList` (kept URLs normalized with `normalizeUrl`); `listSourceKind(source: string): 'stdin' | 'sitemap' | 'file'` (`-` → stdin, `^https?://` → sitemap, else file); `loadUrlList(source: string, deps: { readStdin: () => Promise<string>; fetchSitemapUrls: (url: string) => Promise<string[]> }): Promise<UrlList & { source: string }>` (`source` stored: file basename, `stdin`, or the URL; throws an Error with a readable message for a missing file); `fetchSitemapUrls(url: string, userAgent: string): Promise<string[]>` (discoverSitemaps with `roots: [url]`, `inScope: () => true`, collecting onUrls; default limits); `describeUrlList(l: UrlList): string` → e.g. `Read 3 URLs (1 duplicate, 2 invalid lines skipped)`.

- [ ] Step 1: tests — parse comments/blank/whitespace/invalid/duplicates (canonical: `https://E.com/a` and `https://e.com/a` once)/limit (max 2 of 3 → overLimit 1); `loadUrlList` for a file (temp file), `-` with a fake stdin, a sitemap URL with a fake fetcher; missing file message `List file not found: <path>`; `fetchSitemapUrls` against a fixture index + urlset (no robots.txt request); `describeUrlList` wording for 1 vs many.
- [ ] Step 2: run, expect failures.
- [ ] Step 3: implement.
- [ ] Step 4: run, expect pass (plus `src/crawler/sitemaps.test.ts`).
- [ ] Step 5: commit `feat(sessions): read URL lists`.

### Task 3: Engine list mode

**Files:**
- Modify: `src/crawler/engine.ts`, `src/crawler/scope.ts` (`createScope(..., extraHosts?: Iterable<string>)` adds normalized hosts to `hosts`)
- Test: `src/crawler/engine.list.test.ts`

**Interfaces:**
- Consumes: `store.lists.iterate`, `SessionRecord.mode`.
- Behaviour: in list mode (`session.mode === 'list'`): scope hosts = every listed URL's host; `start('new')` seeds every listed URL in batches of 1,000 (`crawlDepth: 0`, `userData: { listChain: true }`, uniqueKey canonical); `maxCrawlDepth` not set; no hyperlinks or canonical targets queued; redirect/meta-refresh/JS-redirect targets of a `listChain` request are followed whatever their host or the patterns, and keep `listChain`; sitemap discovery skipped; robots-blocked list-chain requests recorded whatever the host; images queued only on listed hosts (`inScope` = `isInternal` in list mode, patterns ignored).

- [ ] Step 1: tests (fixture sites on 127.0.0.1 and 127.0.0.2):
  - crawls exactly the listed URLs in order (concurrency 1), none of their links, at depth 0; no `/sitemap.xml` request;
  - a listed URL on site A redirecting to site B redirecting to a 404 on B: three rows, B's other pages never requested;
  - images on a listed page are fetched;
  - a listed URL disallowed by site B's robots.txt (respectRobotsTxt on) gives a blocked row;
  - restart (`prepareRestart` then `start('new')`) crawls the same list again with no duplicate rows;
  - include/exclude patterns don't stop a listed URL.
- [ ] Step 2: run, expect failures.
- [ ] Step 3: implement.
- [ ] Step 4: run list tests and the existing engine suites, expect pass.
- [ ] Step 5: commit `feat(crawler): list mode`.

### Task 4: List-mode analysis

**Files:**
- Modify: `src/analysis/link-score.ts`, `src/analysis/issue-analysis.ts`
- Test: `src/analysis/link-score.test.ts`, `src/analysis/issue-analysis.test.ts`

**Interfaces:**
- Produces: `LIST_MODE_SKIPPED_ISSUES: ReadonlySet<string>` (the four ids) exported from `issue-analysis.ts`.

- [ ] Step 1: tests — on a list session, link score leaves `link_score` null; orphan/single-inlink/canonical-unlinked hits are not written while e.g. `links-to-broken` still is.
- [ ] Step 2–4: fail, implement (read `store.sessions.get(id)?.mode`), pass.
- [ ] Step 5: commit `feat(analysis): skip link-graph results in list mode`.

### Task 5: List mode in the CLI and TUI

**Files:**
- Modify: `src/sessions/launch.ts` (`LaunchFlags.list?: string`; `{ kind: 'new'; url?: string; list?: string }`; `--list` with a URL or a session flag is a usage error), `src/cli.tsx` (flag, help text; loads the list before rendering; `--list -` without headless is a usage error `--list - (stdin) needs --headless`), `src/app.tsx` (`AppProps.list?: LoadedList`; a list launch creates the session with `createListSession` at crawl start and logs `describeUrlList` to the console; the prompt accepts an existing file path: loads it with `loadUrlList` and starts a list crawl), `README.md` (List mode section, CLI flags)
- Test: `src/sessions/launch.test.ts`, `src/app.input.test.ts` (prompt with a file path starts a list session)

**Interfaces:**
- Produces: `type LoadedList = UrlList & { source: string }`.

- [ ] Step 1: tests — `resolveLaunch([], { list: 'urls.txt' })` → `{ kind: 'new', list: 'urls.txt' }`; with a URL or `--resume` → UsageError; app: typing a temp file path at the prompt and Enter creates a session with mode `list`.
- [ ] Step 2–4: fail, implement, pass.
- [ ] Step 5: commit `feat: list mode from the command line and the start prompt`.

### Task 6: Headless runner

**Files:**
- Create: `src/headless/run.ts`, `src/headless/run.test.ts`
- Modify: `src/export/index.ts` (`exportChoice(store, id, choice: ExportChoice, domain: string, outDir?: string): string[]` returning written paths; pages → csv and json), `src/app.tsx` (E menu uses `exportChoice`), move `ExportChoice` type to `src/export/index.ts` (re-exported from view-state)

**Interfaces:**
- Produces:
  ```ts
  export type FailOn = 'high' | 'medium' | 'low';
  export interface HeadlessJob {
      store: Store;
      sessionId: number;
      mode: 'new' | 'resume' | 'export-only';
      exports: ExportChoice[];
      outputDir: string;
      failOn: FailOn | null;
      stderr: (line: string) => void;
      stdout: (line: string) => void;
      signal: AbortSignal;          // abort = stop the crawl
      progressIntervalMs?: number;  // default 5000
      engineTuning?: EngineTuning;
  }
  export async function runHeadless(job: HeadlessJob): Promise<number>; // exit code
  export function formatProgress(p: { pages: number; queued: number; errors: number; perSecond: number }): string;
  export function failOnMatched(store: Store, sessionId: number, failOn: FailOn): boolean;
  ```
- Behaviour: engine log lines WARNING/ERROR → stderr as `warning: …`/`error: …`; summary lines on stdout: `Session <id> finished: <n> pages`, `Status: 2xx <a> · 3xx <b> · 4xx <c> · 5xx <d> · no response <e>`, `Issues: high <h> · medium <m> · low <l>`, then `Exported <path>` per file. Interrupted (signal aborted before completion) → status `stopped`, `Stopped: resume with --resume <id>` on stderr, exit 130, no exports. Crawl error → exit 1.

- [ ] Step 1: tests (fixture site): new crawl exits 0, stdout summary lines, export files exist in a temp dir; `failOn: 'high'` with a 404 page linked (broken-link issue priority checked from the registry) exits 2; abort during a slow page → 130 and session `stopped`; `export-only` on a finished session writes files without crawling; `formatProgress` string; progress line emitted with `progressIntervalMs: 50`.
- [ ] Step 2–4: fail, implement, pass; existing app export test still passes.
- [ ] Step 5: commit `feat(headless): runner with exports and exit codes`.

### Task 7: Headless CLI

**Files:**
- Create: `src/headless/config.ts`, `src/headless/config.test.ts`, `src/headless/flags.ts`, `src/headless/flags.test.ts`
- Modify: `src/cli.tsx`, `README.md` (Headless mode section with a cron/CI example)

**Interfaces:**
- Produces: `parseConfig(json: string): Partial<CrawlOptions>` (throws `UsageError` naming the key: unknown key, wrong type, number out of range — `maxConcurrency` 1–50, `requestDelayMs` ≥ 0, `maxPages` ≥ 1, `maxDepth` ≥ 0, `renderWaitMs` 0–60000, enums for `screenshots`/`crawlScope`, `include`/`exclude` string arrays passing `validatePattern`, `viewport` `{preset,width,height}`); `resolveHeadless(flags: { headless?: boolean; export?: string; outputDir?: string; failOn?: string; config?: string; maxPages?: string }, isTty: boolean, crawlRequested: boolean): { headless: boolean; exports: ExportChoice[]; outputDir: string; failOn: FailOn | null }` (throws UsageError for unknown export ids, bad fail-on, a missing output dir, or headless-only flags without headless).
- CLI: builds options (`DEFAULT_CRAWL_OPTIONS` ⊕ config ⊕ `--max-pages`), creates the session (URL or list), prepares resume/restart as today, installs SIGINT/SIGTERM → abort, `process.exit(await runHeadless(...))`. Non-headless path unchanged.

- [ ] Step 1: tests — config: valid subset passes; unknown key, string for number, out-of-range, bad pattern each throw naming the key. flags: `--export pages,bogus` throws; `--fail-on urgent` throws; `--export pages` without headless on a TTY throws; no TTY + crawl requested → headless true; `--output-dir` missing directory throws.
- [ ] Step 2–4: fail, implement, pass. Full suite, tsc, eslint (no new problems).
- [ ] Step 5: commit `feat(cli): headless mode`.
