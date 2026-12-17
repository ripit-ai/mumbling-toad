# Part A: SQLite Crawl Sessions and Engine Restructure — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every crawl is stored as a session in a SQLite file. Sessions can be resumed, restarted, viewed and deleted, and memory use stays flat as crawls grow. All of today's features keep working.

**Architecture:**
- New `src/storage/` layer on `node:sqlite`, with migrations, repositories and a write buffer.
- A SQLite-backed crawlee `IRequestManager`, so the crawl queue lives in the same file.
- The extractor pipeline replaces `extractSeoData`.
- The engine becomes an orchestrator that writes to the store.
- The UI (table, detail, export, sidebar) reads from the store in windows, never holding all rows.

**Tech Stack:** Node 26 `node:sqlite` (`DatabaseSync`), crawlee 4.0.0 `CheerioCrawler`, Ink 6 / React 19, meow 13, vitest 5, TypeScript ESM.

**Spec:** [docs/superpowers/specs/2026-12-15-sqlite-sessions-and-tier0-design.md](../specs/2026-12-15-sqlite-sessions-and-tier0-design.md). Read sections 2, 3, 5.1–5.5a, 5.11, 5.12 and 6 before starting. Part B, [2026-12-15-part-b-tier0-features.md](2026-12-15-part-b-tier0-features.md), builds on this.

## Global Constraints

- **Runtime:** Node `^26.15.0`, pnpm 12. No new dependencies in Part A. SQLite is `node:sqlite` only.
- **Pragmas:** `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`, `temp_store=MEMORY`.
- **Schema version:** in `PRAGMA user_version`. Refuse newer versions and foreign files; never modify them.
- **Default db path:**
  - Linux: `$XDG_DATA_HOME/mumbling-toad/crawls.db`, else `~/.local/share/mumbling-toad/crawls.db`
  - macOS: `~/Library/Application Support/mumbling-toad/crawls.db`
  - Windows: `%LOCALAPPDATA%\mumbling-toad\crawls.db`
- **Write buffer:** flushes every 250 ms or at 500 ops, and on pause, stop and exit, in `BEGIN IMMEDIATE … COMMIT`.
- **Locking:**
  - Heartbeat every 5 s.
  - A `running` or `paused` session is treated as `interrupted` when its heartbeat is older than 30 s or its `owner_pid` is dead.
- **Nothing written to `./storage` or the cwd**, except the user's `--db` path, exports, and the existing debug log.
- **URL identity:** `canonicalizeUrl` (Task 1) everywhere a URL becomes a key: queue `uniqueKey`, `urls.url`.
- **Scope on resume:** locked to the session's stored options. Only `maxPages`, `maxConcurrency` and `requestDelayMs` may change.
- **Gates per task:** `pnpm test` green. `pnpm exec tsc --noEmit` shows no errors beyond the 18 baseline errors. `pnpm lint` shows no errors beyond the 40 baseline. Capture both baselines in Task 1 Step 0.

## Review Focus

1. **Killed mid-flush** (`kill -9` while the buffer holds rows). On resume, no duplicate page rows, no lost queue items, and in-flight URLs are crawled again. Owner: Task 7 (resume integration test).
2. **`--db` pointing at a non-SQLite file or another app's database.** Clear refusal; the file is untouched. Owner: Task 2.
3. **Two terminals resuming the same session.** The second is refused with the owning pid. Owner: Task 3 (lock test) and Task 9 (`prepareResume` test).
4. **Scrolling and follow mode on a 100k-row session** stay responsive. Only the visible window is read. Owner: Task 8 (window read count test).
5. **Export of a large session** doesn't load all rows. It streams in 5,000-row batches. Owner: Task 8 (export iterates the generator; test asserts batch reads).

---

### Task 1: URL identity and default db path utilities

**Files:**
- Modify: `src/utils.ts`
- Create: `src/storage/paths.ts`
- Test: `src/utils.test.ts` (extend), `src/storage/paths.test.ts`

**Interfaces:**
- Produces:
  - `canonicalizeUrl(url: string, base?: string): string`: throws on invalid URL. Lowercases scheme and host, drops default port (`:80` http, `:443` https) and fragment. Keeps path (including trailing slash), query order and `utm_*`.
  - `defaultDbPath(opts?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; home?: string }): string`

- [ ] **Step 0: Capture baselines.** Run `pnpm exec tsc --noEmit 2>&1 | grep -c "error TS"` (expect 18) and `pnpm lint 2>&1 | grep -c " error "`. Record both numbers in the task notes.
- [ ] **Step 1: Write failing tests**

```ts
// src/utils.test.ts
describe('canonicalizeUrl', () => {
  it('keeps trailing slash distinct', () => {
    expect(canonicalizeUrl('https://Example.com/a/')).toBe('https://example.com/a/');
    expect(canonicalizeUrl('https://example.com/a')).toBe('https://example.com/a');
  });
  it('drops fragment and default port', () => {
    expect(canonicalizeUrl('https://example.com:443/x#top')).toBe('https://example.com/x');
    expect(canonicalizeUrl('http://example.com:80/')).toBe('http://example.com/');
  });
  it('keeps query order and utm params', () => {
    expect(canonicalizeUrl('https://e.com/?b=2&a=1&utm_source=x')).toBe('https://e.com/?b=2&a=1&utm_source=x');
  });
  it('resolves relative against base', () => {
    expect(canonicalizeUrl('../c', 'https://e.com/a/b/')).toBe('https://e.com/a/c');
  });
  it('throws on garbage', () => { expect(() => canonicalizeUrl('not a url')).toThrow(); });
});
// src/storage/paths.test.ts
it('linux uses XDG_DATA_HOME', () =>
  expect(defaultDbPath({ env: { XDG_DATA_HOME: '/x' }, platform: 'linux', home: '/h' })).toBe('/x/mumbling-toad/crawls.db'));
it('linux falls back to ~/.local/share', () =>
  expect(defaultDbPath({ env: {}, platform: 'linux', home: '/h' })).toBe('/h/.local/share/mumbling-toad/crawls.db'));
it('darwin', () =>
  expect(defaultDbPath({ env: {}, platform: 'darwin', home: '/h' })).toBe('/h/Library/Application Support/mumbling-toad/crawls.db'));
it('win32', () =>
  expect(defaultDbPath({ env: { LOCALAPPDATA: 'C:\\L' }, platform: 'win32', home: 'C:\\h' })).toBe('C:\\L\\mumbling-toad\\crawls.db'));
```

- [ ] **Step 2:** Run `pnpm test src/utils.test.ts src/storage/paths.test.ts`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement.** Use `new URL()` for `canonicalizeUrl`. Use `path.posix` / `path.win32` by platform for `defaultDbPath`. Leave the existing `normalizeUrl` (prompt input) unchanged.
- [ ] **Step 4:** Run the same tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(storage): add canonicalizeUrl and default db path`.

### Task 2: Database open, schema v1 and migrations

**Files:**
- Create: `src/storage/db.ts`, `src/storage/schema.ts`
- Test: `src/storage/db.test.ts`

**Interfaces:**
- Produces:
  - `SCHEMA_VERSION = 1`
  - `MIGRATIONS: readonly string[]`: index `i` upgrades to version `i+1`
  - `class SchemaError extends Error`
  - `openDatabase(path: string): DatabaseSync`: `':memory:'` allowed. Creates parent dirs, sets pragmas, migrates.
  - `migrate(db: DatabaseSync): void`

**Schema v1:** exactly the tables and columns in spec 5.3, including `sessions.scope_host`. All child tables have `session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE`. Indexes:
- `pages(session_id, url_id)` UNIQUE
- `pages(session_id, seq)`
- `urls(session_id, url)` UNIQUE
- `links(session_id, to_url_id)` and `links(session_id, from_url_id)`
- `queue(session_id, unique_key)` UNIQUE
- `queue(session_id, state, id)`

`pages.seq` is per session: assigned as `COALESCE(MAX(seq),0)+1` on first insert.

- [ ] **Step 1: Write failing tests**

```ts
it('creates schema at version 1 with WAL', () => {
  const p = tmpFile(); const db = openDatabase(p);
  expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
  expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
  const tables = db.prepare("select name from sqlite_master where type='table' order by name").all().map(r => r.name);
  expect(tables).toEqual(expect.arrayContaining(['links','pages','queue','redirect_chains','sessions','urls']));
});
it('is idempotent on reopen', () => { const p = tmpFile(); openDatabase(p).close(); expect(() => openDatabase(p)).not.toThrow(); });
it('creates missing parent directories', () => { const p = join(tmpDir(), 'a/b/c.db'); openDatabase(p); expect(existsSync(p)).toBe(true); });
it('refuses newer schema version', () => {
  const p = tmpFile(); const raw = new DatabaseSync(p); raw.exec('PRAGMA user_version = 99'); raw.close();
  expect(() => openDatabase(p)).toThrow(SchemaError);
});
it('refuses foreign database and leaves it untouched', () => {
  const p = tmpFile(); const raw = new DatabaseSync(p); raw.exec('create table other(x)'); raw.close();
  const before = readFileSync(p); expect(() => openDatabase(p)).toThrow(SchemaError); expect(readFileSync(p)).toEqual(before);
});
it('refuses non-sqlite file', () => { const p = tmpFile(); writeFileSync(p, 'hello'); expect(() => openDatabase(p)).toThrow(SchemaError); });
it('cascades session delete', () => { /* insert session + page + url, delete session, child counts are 0 */ });
```

`tmpFile()` / `tmpDir()` use `mkdtempSync(join(os.tmpdir(), 'mt-'))`. Put them in `src/storage/test-helpers.ts` and reuse them in later tasks.

- [ ] **Step 2:** Run `pnpm test src/storage/db.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - A "foreign" file is `user_version = 0` with any table present.
  - Wrap the non-SQLite open or read error (`file is not a database`) as `SchemaError` with the message `"<path> is not a MumblingToad database"`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(storage): open database with schema v1 and migrations`.

### Task 3: Session repository and locking

**Files:**
- Create: `src/storage/sessions.ts`
- Modify: `src/crawler/types.ts` (export `SessionStatus`)
- Test: `src/storage/sessions.test.ts`

**Interfaces:**
- Consumes: `openDatabase` (Task 2).
- Produces:

```ts
export type SessionStatus = 'running' | 'paused' | 'interrupted' | 'stopped' | 'finished';
export interface SessionRecord {
  id: number; startUrl: string; options: CrawlOptions; status: SessionStatus; scopeHost: string | null;
  createdAt: number; startedAt: number | null; endedAt: number | null; updatedAt: number;
  appVersion: string; crawleeVersion: string; ownerPid: number | null; heartbeatAt: number | null;
  stats: CrawlStats | null; pausedDurationMs: number; analysisStatus: string | null; analysisCompletedAt: number | null;
}
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const STALE_HEARTBEAT_MS = 30_000;
export class SessionLockedError extends Error { constructor(readonly sessionId: number, readonly ownerPid: number) }
export class SessionRepo {
  constructor(db: DatabaseSync, isAlive?: (pid: number) => boolean);  // default: process.kill(pid, 0) try/catch
  create(input: { startUrl: string; options: CrawlOptions; appVersion: string; crawleeVersion: string }): SessionRecord; // status 'running'
  get(id: number): SessionRecord | undefined;      // runs reconcileStale first
  list(): SessionRecord[];                          // newest first, runs reconcileStale first
  update(id: number, patch: Partial<Omit<SessionRecord, 'id' | 'createdAt'>>): void; // always bumps updatedAt
  delete(id: number): void;
  acquireLock(id: number, now?: number): void;      // throws SessionLockedError if a fresh live lock by another pid exists
  heartbeat(id: number, now?: number): void;
  releaseLock(id: number): void;
  reconcileStale(now?: number): void;               // running|paused with stale/dead owner -> 'interrupted', clears owner
}
```

- [ ] **Step 1: Write failing tests**
  - `create` returns `status 'running'`, and `options` round-trip deep-equal.
  - `list` returns newest first.
  - `acquireLock` by another live pid with heartbeat `now-1000` throws `SessionLockedError` with `ownerPid`.
  - Same with a heartbeat `now-31_000`: lock is acquired.
  - Same with a dead pid (`isAlive = () => false`): lock is acquired.
  - `reconcileStale`: a `running` session with heartbeat `now-31_000` becomes `interrupted` and `ownerPid` is null.
  - `finished` is never changed by `reconcileStale`.
  - `delete` removes the session row.
- [ ] **Step 2:** Run `pnpm test src/storage/sessions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Store `options`/`stats` as JSON text. Map snake_case columns to camelCase in one `rowToSession` helper.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(storage): add session repository with locking`.

### Task 4: URL interning, page repository, write buffer and Store

**Files:**
- Create: `src/storage/urls.ts`, `src/storage/pages.ts`, `src/storage/write-buffer.ts`, `src/storage/store.ts`
- Modify: `src/crawler/types.ts` (new `PageData` shape)
- Test: `src/storage/pages.test.ts`, `src/storage/write-buffer.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces. `PageData` replaces the old shape in `src/crawler/types.ts`:

```ts
export type FetchStatus = 'ok' | 'redirect' | 'http-error' | 'network-error' | 'blocked-robots' | 'non-html';
export type RedirectType = '301' | '302' | '303' | '307' | '308' | 'meta-refresh';
export interface PageData {
  seq: number; url: string; finalUrl: string; statusCode: number | null; fetchStatus: FetchStatus;
  errorMessage: string | null; contentType: string; responseTimeMs: number; crawlDepth: number;
  title: string; metaDescription: string; h1: string; wordCount: number; canonical: string;
  metaRobots: string; xRobotsTag: string; isIndexable: boolean; indexabilityReasons: string[];
  redirectUrl: string | null; redirectType: RedirectType | null;
  inlinksCount: number | null; uniqueInlinksCount: number | null; outlinksCount: number | null; crawledAt: number;
}
export type NewPage = Omit<PageData, 'seq' | 'inlinksCount' | 'uniqueInlinksCount'>;
```

```ts
export class UrlRepo { constructor(db: DatabaseSync, cacheSize?: number /* 50_000 */);
  intern(sessionId: number, url: string): number; idOf(sessionId: number, url: string): number | undefined;
  urlOf(sessionId: number, id: number): string | undefined; clearCache(): void; }
export class PageRepo { constructor(db: DatabaseSync, urls: UrlRepo);
  upsert(sessionId: number, page: NewPage): number;           // returns seq; re-crawl of same url keeps seq, replaces fields
  count(sessionId: number): number;
  countFetched(sessionId: number): number;                     // fetch_status != 'blocked-robots'
  window(sessionId: number, offset: number, limit: number): PageData[];  // ORDER BY seq
  getByUrl(sessionId: number, url: string): PageData | undefined;
  iterate(sessionId: number, batchSize?: number /* 5000 */): Generator<PageData>;  // keyset on seq
  clearSession(sessionId: number): void; }                     // deletes pages, links, urls, queue, redirect_chains for session
export class WriteBuffer { constructor(db: DatabaseSync, opts?: { flushMs?: number; maxOps?: number });
  enqueue(op: () => void): void; flush(): void; start(): void; stop(): void; get pending(): number; }
export class Store { static open(path: string): Store; readonly path: string; readonly db: DatabaseSync;
  readonly sessions: SessionRepo; readonly urls: UrlRepo; readonly pages: PageRepo; readonly buffer: WriteBuffer;
  close(): void; }   // close flushes and stops the buffer
```

**Upsert is idempotent by `(session_id, url_id)`.** This is how a crash between a page write and the queue's handled mark is made harmless. It deviates from the spec's "same transaction" wording, but meets its requirement: no duplicates, at worst a page crawled again. Note it in the commit body.

- [ ] **Step 1: Write failing tests**
  - `intern` returns the same id for the same canonical URL, and a different id for `/a` vs `/a/`.
  - `upsert` twice for one URL leaves `count = 1` and keeps the original `seq`.
  - `window(sid, 10, 5)` returns `seq` 11–15.
  - `iterate` with `batchSize 3` over 7 rows yields 7 in seq order. Spy on `db.prepare(...).all` to confirm 3 batch reads.
  - `countFetched` excludes a `blocked-robots` row.
  - `clearSession` leaves zero rows for that session and doesn't touch another session.
  - `indexabilityReasons` round-trips as an array.
  - WriteBuffer:
    - `enqueue` ×3 then `flush` runs all three in one transaction (a failing third op rolls back the first two and rethrows).
    - Auto-flush at `maxOps: 2` after the 2nd enqueue.
    - Timer flush at `flushMs: 20` (use `vi.useFakeTimers()`).
- [ ] **Step 2:** Run `pnpm test src/storage`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `UrlRepo` uses a `Map`-based LRU in front of `INSERT OR IGNORE` + `SELECT id`. URLs are passed through `canonicalizeUrl` by callers, not here.
  - `PageRepo.upsert` uses `INSERT … ON CONFLICT(session_id,url_id) DO UPDATE`.
- [ ] **Step 4:** Run `pnpm test src/storage`. Expected: PASS. `tsc` will now fail in files using the old `PageData`; that's expected until Task 8. Run only `pnpm test src/storage` at this step.
- [ ] **Step 5: Commit** `feat(storage): add url interning, page repository, write buffer and store`.

> **Note:** to keep `main` buildable per commit, Tasks 4–8 may keep the old interface under the name `LegacyPageData` until Task 8 removes it. That's the implementer's choice.

### Task 5: Stats rebuild from the database

**Files:**
- Create: `src/storage/stats.ts`
- Modify: `src/crawler/types.ts` (`CrawlStats` gains `blockedByRobots: number`, default 0)
- Test: `src/storage/stats.test.ts`

**Interfaces:**
- Produces: `rebuildStats(store: Store, sessionId: number, pendingInQueue: number): CrawlStats`
  - `pagesCrawled = countFetched`
  - `errors` = rows where `fetch_status IN ('http-error','network-error')`
  - `statusCodes` by class over non-null status
  - `contentTypes` by mime (before `;`)
  - indexable / non-indexable over fetched rows
  - `totalResponseTimeMs` over rows excluding `network-error` and `blocked-robots`
  - `blockedByRobots` count
  - `startTime` = session `startedAt`; `pausedDurationMs` from the session
  - `uniqueUrlsFound = pagesCrawled + pendingInQueue`
- [ ] **Step 1: Write a failing test.** Seed rows: 3 ok (one non-indexable), 1 redirect 301, 1 http-error 404, 1 network-error, 1 blocked-robots. Assert:
  - `pagesCrawled 6`, `errors 2`, `blockedByRobots 1`
  - `statusCodes` = `{ '2xx': 3, '3xx': 1, '4xx': 1 }`
  - `totalResponseTimeMs` excludes the network-error row's time
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3: Implement** with grouped SQL queries, not row iteration.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(storage): rebuild crawl stats from database`.

### Task 6: Extractor pipeline and indexability

**Files:**
- Create: `src/crawler/extractors/index.ts`, `title.ts`, `meta-description.ts`, `headings.ts`, `word-count.ts`, `canonical.ts`, `directives.ts`
- Create: `src/crawler/indexability.ts`
- Delete: `src/crawler/extractor.ts`
- Move/adapt: `src/crawler/extractor.test.ts` → `src/crawler/extractors/extractors.test.ts`
- Test: also `src/crawler/indexability.test.ts`

**Interfaces:**
- Produces:

```ts
export interface ExtractContext { $: CheerioAPI; response: Response; url: string; finalUrl: string; }
export interface Extractor<T extends object> { id: string; extract(ctx: ExtractContext): T; }
export interface ExtractedFields { title: string; metaDescription: string; h1: string; wordCount: number;
  canonical: string; metaRobots: string; xRobotsTag: string; }
export const EXTRACTORS: readonly Extractor<Partial<ExtractedFields>>[];
export function runExtractors(ctx: ExtractContext, extractors?: readonly Extractor<object>[]): ExtractedFields;
// indexability.ts
export function deriveIndexability(input: { fields: Pick<ExtractedFields, 'canonical' | 'metaRobots' | 'xRobotsTag'>;
  statusCode: number | null; fetchStatus: FetchStatus; finalUrl: string }): { isIndexable: boolean; reasons: string[] };
```

**Reason strings and order:**
- `'noindex meta tag'`
- `'X-Robots-Tag noindex'`
- `'canonical mismatch'`
- `` `HTTP ${status}` `` (≥ 400)
- `'redirect'` (fetchStatus `redirect`)
- `'blocked by robots.txt'`
- `'non-HTML content'`
- `'no response'` (network-error)

The first three keep today's priority. The canonical comparison keeps today's private `normalizeUrl` semantics (trailing-slash-insensitive), moved into `indexability.ts`.

- [ ] **Step 1: Port tests.** Every existing `extractSeoData` case becomes either:
  - a `runExtractors` assertion on the field, or
  - a `deriveIndexability` assertion, where the expected `indexabilityReason: X` becomes `reasons[0] === X`.

  The case count must not drop. Add new cases:
  - noindex + canonical mismatch gives `reasons` = `['noindex meta tag','canonical mismatch']`
  - 404 + noindex gives both reasons
  - `fetchStatus 'network-error'` gives `['no response']`
- [ ] **Step 2:** Run `pnpm test src/crawler`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.** One extractor per file, each returning only its own keys.
  - `directives.ts` returns `metaRobots` (lowercased content of `meta[name=robots]`) and `xRobotsTag` (lowercased header).
  - `runExtractors` merges over defaults (`''` / `0`).
- [ ] **Step 4:** Run `pnpm test src/crawler`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(crawler): split extraction into extractor pipeline and multi-reason indexability`.

### Task 7: SQLite request manager

**Files:**
- Create: `src/crawler/request-manager.ts`
- Create: `src/test-support/fixture-site.ts`, a reusable local HTTP fixture
- Test: `src/crawler/request-manager.test.ts`

**Interfaces:**
- Consumes: `Store` (Task 4), `canonicalizeUrl` (Task 1).
- Produces:

```ts
export class SqliteRequestManager implements IRequestManager {
  constructor(store: Store, sessionId: number, opts?: { lockSecs?: number /* 60 */ });
  resetInProgress(): number;   // in-progress -> pending; returns count
  // + all IRequestManager / IRequestLoader methods (spec §3 list)
}
// fixture-site.ts
export interface FixtureRoute { status?: number; headers?: Record<string, string>; body?: string; delayMs?: number }
export interface FixtureSite { url: string; requests: { path: string; headers: Record<string, string | string[] | undefined> }[]; close(): Promise<void> }
export function startFixtureSite(routes: Record<string, FixtureRoute | ((req: IncomingMessage) => FixtureRoute)>): Promise<FixtureSite>;
// unknown path -> 404 text/html
```

**Behavior:**
- `addRequest` / `addRequestsBatched`:
  - set `uniqueKey = canonicalizeUrl(url)` when the source has no explicit `uniqueKey`
  - `INSERT OR IGNORE`
  - return `wasAlreadyPresent` correctly
  - write directly (one transaction per batch), not via the write buffer, so `fetchNextRequest` sees them
- `fetchNextRequest`: lowest id where `state='pending'` or (`state='in-progress'` and `locked_until < now`). Sets `in-progress`, `locked_until = now + lockSecs*1000`, and returns `new Request(JSON.parse(request_json))`.
- `forefront: true` gets a negative ordering key. Add an `order_key REAL` column via migration 2 if needed; the implementer bumps `SCHEMA_VERSION` with a migration, never by editing v1.
- `markRequestAsHandled`: goes through `store.buffer.enqueue`.
- `reclaimRequest`: direct write, `pending`, stores the updated `request_json`.
- `checkReadiness`: returns `finished` when there are no pending or in-progress rows and no buffered handled marks. Flush first.

- [ ] **Step 1: Write failing tests**
  - Unit:
    - FIFO across 3 adds.
    - Duplicate add returns `wasAlreadyPresent: true`.
    - `/a` and `/a/` are both added.
    - A fetched-but-unhandled request with `lockSecs: 0` is fetchable again.
    - `reclaimRequest` preserves `retryCount`.
    - `resetInProgress` returns 1 after one fetch.
    - Counts (`getTotalCount`, `getPendingCount`, `getHandledCount`) after mixed operations.
    - `checkReadiness` gives `ready` then `finished`.
  - **Integration (Review Focus 1):**
    - Fixture site of 30 pages, each linking to the next 3.
    - Run `CheerioCrawler({ requestManager, maxRequestsPerCrawl: 10, configuration: new Configuration({ persistStorage: false }) })` whose handler upserts a page and `enqueueLinks()`. **Do not flush on exit**: simulate the kill by discarding the store without `close()`.
    - Reopen `Store.open(samePath)`, `resetInProgress()`, run again without the limit.
    - Assert page count = 30, no duplicate `url_id`, and every fixture path was requested at least once.
- [ ] **Step 2:** Run `pnpm test src/crawler/request-manager.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Verify with the integration test whether crawlee calls any member beyond the interface (log a warning in a `Proxy` during the test if unsure). Implement anything it calls.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(crawler): add SQLite-backed request manager`.

### Task 8: Engine and UI on the store (the switch-over)

**Files:**
- Modify: `src/crawler/engine.ts`, `src/app.tsx`, `src/components/table.tsx`, `src/components/page-detail.tsx`, `src/components/sidebar.tsx`, `src/components/status-bar.tsx`, `src/export/index.ts`, `src/export/csv.ts`, `src/export/json.ts`, `src/constants.ts`, `src/cli.tsx`
- Test: `src/crawler/engine.test.ts` (new), `src/export/*.test.ts` (update), `src/components/table-window.test.ts` (new, pure helper)

**Interfaces:**
- Consumes: Tasks 2–7.
- Produces:

```ts
export interface EngineCallbacks {
  onPagesWritten: (totalPages: number) => void;   // after each buffer flush that wrote pages
  onStatsUpdate: OnStatsUpdate; onCrawlComplete: (stats: CrawlStats) => void; onCrawlError: OnCrawlError;
  onLogMessage?: (level: string, message: string) => void; debugLevel?: DebugLevel;
}
export class CrawlEngine {
  constructor(store: Store, sessionId: number, callbacks: EngineCallbacks);   // options from store.sessions.get(id).options
  start(mode: 'new' | 'resume'): Promise<void>;  // resume: resetInProgress, rebuildStats, maxRequestsPerCrawl = maxPages - countFetched
  pause(): void; resume(): void; togglePause(): void; get isPaused(): boolean;
  abort(): void;           // q/Ctrl+C: flush buffer, reclaim in-progress to pending, status 'stopped', release lock (sync)
  stop(): Promise<void>;   // natural finish: flush, status 'finished', endedAt, release lock, onCrawlComplete
}
// export
export function exportResults(store: Store, sessionId: number, domain: string, outDir?: string): { csvPath: string; jsonPath: string };
export const CSV_COLUMNS: readonly string[];
// table window helper
export function windowRange(total: number, scrollOffset: number, visibleRows: number): { offset: number; limit: number };
```

**Engine rules:**
- Acquire the lock and start the heartbeat timer (`HEARTBEAT_INTERVAL_MS`) on start.
- Persist the stats snapshot to `sessions.stats` every 5 s and at stop.
- Status is `paused` while paused, `running` otherwise.
- Every page write goes through `store.buffer` as one op: `pages.upsert`. Handled marks go through the request manager.
- **`uniqueKey`:** every enqueue sets `transformRequestFunction: r => ({ ...r, uniqueKey: canonicalizeUrl(r.url) })`.
- **Response-time fix:** `request.userData.startTime` is set **after** the delay sleep.
- `crawlDepth` comes from `request.crawlDepth`.
- **Non-HTML rows** keep today's failedRequestHandler path for now (Part B Task 4 replaces it). They get `fetchStatus 'non-html'`.
- **Errors in `failedRequestHandler`** become `network-error` rows with `statusCode null` and `errorMessage`.

**UI rules:**
- `pages` state and `pageBuffer` are removed from `app.tsx`. They're replaced by `pageCount: number` and `dataVersion: number`, both bumped by `onPagesWritten`.
- `Table` props become `{ total; getRows: (offset: number, limit: number) => PageData[]; dataVersion; isFocused; width; availableHeight?; onSelect? }`. It reads only `windowRange(...)` rows, memoized on `[offset, limit, dataVersion]`.
- **Table status cell:** a null `statusCode` renders as `blocked` when `fetchStatus === 'blocked-robots'` and as `—` otherwise. Export this as `formatStatusCell(page: PageData): string` from `table.tsx` and test both cases with the `windowRange` tests. A `crawlDepth` of `-1` renders as `—`.
- `PageDetail` receives `PageData` (re-read via `getByUrl` on open) and shows all `indexabilityReasons`, `fetchStatus`, `crawlDepth` and `errorMessage`.
- The status bar shows a shortened db path and `#<sessionId>`.
- **Export:**
  - `CSV_COLUMNS` = today's 11 (`indexabilityReason` replaced by `indexabilityReasons` joined `'; '`), plus `canonical, fetchStatus, crawlDepth`.
  - Part B adds the redirect and inlink columns.
  - JSON writes `{ session: {id,startUrl,options,startedAt,endedAt}, stats, pages: [...] }` by streaming the `pages` array through `fs.writeSync` per batch.
- **Temporary wiring in `cli.tsx`:** open `Store.open(defaultDbPath())` and create a new session per run, so the app works end to end. Task 9 replaces this with real flags.

- [ ] **Step 1: Write failing tests**
  - `windowRange`: `(100, 95, 10)` gives `{offset: 90, limit: 10}`; `(5, 0, 10)` gives `{offset: 0, limit: 5}`.
  - Export:
    - CSV header equals `CSV_COLUMNS`.
    - JSON parses and has `session.id`.
    - Export over a 12,000-row session calls `pages.iterate` (spy) and never `pages.window` with a limit > 5,000.
  - Engine integration (fixture site, temp db):
    - Crawls 5 linked pages and writes 5 rows with `fetchStatus 'ok'`.
    - Session ends `finished` with `endedAt` set and lock released.
    - `responseTimeMs` < `requestDelayMs` for a route with no delay, with `requestDelayMs: 300`. This pins the timing fix.
    - A route with `delayMs: 60_000` and `requestHandlerTimeoutSecs` lowered via a test-only option produces a `network-error` row.
    - **Resume:** run with `maxPages: 2`, then `prepare` (direct repo calls) and `start('resume')` with `maxPages: 5`. Assert total 5 rows, no duplicates.
  - **Window read (Review Focus 4):** seed 100,000 rows. `getRows` is called once per scroll step with `limit === visibleRows`, and render time is under 50 ms per step. Measure `window()` with `performance.now()`, not Ink.
- [ ] **Step 2:** Run `pnpm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the engine, then app, table, detail, sidebar, status bar and export, as above. Remove `LegacyPageData` if it was introduced.
- [ ] **Step 4:** Run `pnpm test`, `pnpm exec tsc --noEmit` (≤ baseline errors) and `pnpm lint` (≤ baseline). Smoke test: `pnpm dev https://example.com`. The table fills, `e` exports, and quitting leaves a session in the default db (`sqlite3` isn't required; check with `node -e` and `DatabaseSync`).
- [ ] **Step 5: Commit** `feat: store crawl results in SQLite sessions and read UI from the store`.

### Task 9: CLI flags, session lifecycle, resume/restart/open/delete

**Files:**
- Create: `src/sessions/launch.ts` (pure flag resolution), `src/sessions/lifecycle.ts`, `src/sessions/format.ts`
- Modify: `src/cli.tsx`, `src/app.tsx`
- Test: `src/sessions/launch.test.ts`, `src/sessions/lifecycle.test.ts`, `src/sessions/format.test.ts`

**Interfaces:**
- Consumes: `Store`, `SessionRepo`, `SqliteRequestManager.resetInProgress`, `PageRepo.clearSession`, `CrawlEngine.start`.
- Produces:

```ts
export type LaunchPlan =
  | { kind: 'new'; url?: string } | { kind: 'resume'; id: number } | { kind: 'restart'; id: number }
  | { kind: 'open'; id: number } | { kind: 'list' } | { kind: 'delete'; id: number; yes: boolean };
export function resolveLaunch(input: string[], flags: { sessions?: boolean; resume?: number; restart?: number;
  open?: number; deleteSession?: number; yes?: boolean }): LaunchPlan;   // throws UsageError on conflicts
export class UsageError extends Error {}
export type RuntimeOverrides = Partial<Pick<CrawlOptions, 'maxPages' | 'maxConcurrency' | 'requestDelayMs'>>;
export function createSession(store: Store, startUrl: string, options: CrawlOptions): SessionRecord;
export function prepareResume(store: Store, id: number, overrides?: RuntimeOverrides): SessionRecord; // acquires lock, resets in-progress
export function prepareRestart(store: Store, id: number): SessionRecord;  // acquires lock, clearSession, re-seeds start url, stats reset
export function hasPendingWork(store: Store, id: number): boolean;
export function formatSessionList(sessions: SessionRecord[], pageCounts: Map<number, number>, queued: Map<number, number>): string;
```

**CLI** per spec 5.4: `--db <path>`, `--sessions`, `--resume <id>`, `--restart <id>`, `--open <id>`, `--delete-session <id>`, `--yes`.

**Usage errors** (exit 1, message on stderr):
- more than one of resume/restart/open/delete/sessions
- a positional URL together with any of them
- non-integer id
- unknown session id: `Session 7 not found in <path>`
- `SchemaError`
- `SessionLockedError`: `Session 3 is being crawled by process 4242`

**Behavior:**
- `--sessions` prints `formatSessionList` and exits without rendering Ink.
- `--delete-session` without `--yes` asks `Delete session N (<url>, <pages> pages)? [y/N]` on stdin, then exits.
- `--resume` on a session where `hasPendingWork` is false and max pages has been reached prints `Session N has no pending URLs; opening read-only.` and behaves as `--open`.
- `App` props become `{ store: Store; launch: LaunchPlan; debugLevel?: DebugLevel }`.
- **In `app.tsx`:**
  - `kind 'open'` or a finished session starts in the `'finished'` state with stats from `rebuildStats` and no engine.
  - `resume` / `restart` go to a pre-start Options step limited to the three runtime fields (Task 10's read-only mode handles the rest), then `engine.start('resume')`.
  - `new` keeps the prompt flow and calls `createSession` when the crawl starts.
  - **The options-restart bug:** the engine effect no longer depends on `options`. It depends on `[state, sessionId]`.
- [ ] **Step 1: Write failing tests**
  - `resolveLaunch`:
    - `(['https://x'], {})` gives `{kind:'new', url:'https://x'}`.
    - `([], {resume: 3})` gives resume 3.
    - `([], {resume: 3, restart: 4})` throws `UsageError`.
    - `(['https://x'], {open: 2})` throws.
    - `([], {deleteSession: 2})` gives `yes: false`.
  - Lifecycle:
    - `prepareResume` on a `stopped` session returns the record with status `running` and an in-progress row reset.
    - `prepareResume` with a fresh lock by a live other pid throws `SessionLockedError` (Review Focus 3).
    - `prepareResume` overrides `maxPages` and persists it in `options`, while `maxDepth` stays unchanged even if passed via a cast.
    - `prepareRestart` leaves 0 pages and exactly 1 pending queue row (the start URL), and keeps the same id.
  - `formatSessionList`: a header plus one aligned line per session containing id, status, start URL and pages.
- [ ] **Step 2:** Run `pnpm test src/sessions`. Expected: FAIL.
- [ ] **Step 3: Implement** as specified.
- [ ] **Step 4:** Run `pnpm test` and the gates. Manual check in a temp dir:
  - `pnpm dev --db /tmp/t.db https://example.com`, then `q` after a few pages.
  - `pnpm dev --db /tmp/t.db --sessions` shows `stopped`.
  - `--resume 1` continues; `--open 1` browses; `--delete-session 1 --yes` removes it.
- [ ] **Step 5: Commit** `feat(cli): add --db and session flags with resume, restart, open and delete`.

### Task 10: Sessions screen and read-only Options during a crawl

**Files:**
- Create: `src/components/sessions-screen.tsx`
- Modify: `src/components/prompt.tsx` (Ctrl+S), `src/components/options.tsx`, `src/app.tsx`, `README.md`, `docs/screaming-frog-feature-roadmap.md` (Known gaps: remove "Results live in memory" and "Options restart the crawl")
- Test: `src/components/options-mode.test.ts` (pure helper)

**Interfaces:**
- Consumes: `formatSessionList` data, `prepareResume`, `prepareRestart`, `SessionRepo.delete`.
- Produces:
  - `type OptionsMode = 'edit' | 'runtime-only' | 'read-only'`
  - `editableFields(mode: OptionsMode): (keyof CrawlOptions)[]`: `edit` returns all; `runtime-only` returns `['maxPages','maxConcurrency','requestDelayMs']`; `read-only` returns `[]`
  - `Options` gains a `mode` prop and shows the note `Changes apply to the next session.` in `read-only`

**Sessions screen:**
- Opened from the prompt with Ctrl+S.
- Lists sessions using the same columns as `--sessions`, with ↑↓ selection.
- Actions:
  - `r` resume
  - `R` restart (confirm `y/N`)
  - `v` view (read-only)
  - `d` delete (confirm `y/N`)
  - Esc back
- Locked sessions show `(in use by <pid>)` and refuse `r`/`R` with a status message.
- Options opened with `o` during a crawl uses `read-only`.
- [ ] **Step 1: Write a failing test** for `editableFields` (all three modes).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3: Implement** the screen, Options mode, prompt key, and README sections:
  - "Sessions and databases": flags, default path, resume/restart semantics, Ctrl+S
  - updated exports
  - known limitations
- [ ] **Step 4:** Run `pnpm test` and the gates. Manual check:
  - Ctrl+S from the prompt lists the earlier sessions.
  - `v` opens one, and `e` exports it.
  - `o` during a crawl shows read-only, and closing it does not restart the crawl.
- [ ] **Step 5: Commit** `feat(ui): add sessions screen and read-only options during crawl`.
