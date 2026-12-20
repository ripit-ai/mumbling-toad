# Crawl Credentials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Crawl sites that need headers (including Cloudflare Access service tokens), basic auth or a client certificate, without sending a secret to another host or storing one its owner kept out of settings.

**Architecture:** A new `src/credentials/` module parses the format, resolves references into a `Credentials` object, and answers one question for every request: what may this URL receive? A subclass of `ImpitHttpClient` applies that answer in its low-level `fetch`, so pages, images, robots.txt, sitemaps and redirect hops share one rule. Chromium applies the same answer through a DevTools session. Credentials are resolved and checked before a session is created or changed, then handed to the engine.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), crawlee 4, impit, `node:https`, Playwright 1.63, Ink, vitest.

**Spec:** [docs/superpowers/specs/2026-12-20-crawl-credentials-design.md](../specs/2026-12-20-crawl-credentials-design.md)

## Findings from a throwaway test (Playwright 1.63, Chromium)

- `route.continue({ headers })` sends added headers on to another host after a redirect. **Never use it for credentials.**
- A DevTools session on the page (`context.newCDPSession(page)`, `Fetch.enable` at the `Request` stage, `Fetch.continueRequest` with headers) pauses every redirect hop. Deciding per hop sent the headers to the right host each time, including after a same-host redirect, and never to the other host. It works beside the existing `context.route`, can set `Cookie`, and works with `clientCertificates`.
- A server that requires a certificate fails a request without one with `EPROTO` (TLS 1.2) or `ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED` (TLS 1.3).

## Global Constraints

- No new dependencies. Validation stays hand-written.
- Every decision to send a credential goes through `Credentials`. No other code compares hosts.
- A crawl without `auth` behaves exactly as before: same client, no check request, no DevTools session.
- No secret, whatever its source, appears in a log line, an error message or on the screen. Messages name the field or variable.
- Secrets from variables or a credentials file are never written to the database, exports or saved config files. JSON exports show `(hidden)` for values written directly in settings.
- A secret written directly in settings gives a warning and never stops the crawl.
- Headers refused in `auth`: `Host`, `User-Agent`, `Content-Length`, `Connection`, `Transfer-Encoding`. At most 20 headers.
- Text from files is passed through `sanitizeForTerminal` before it is shown.
- Tests use local servers only, a temporary settings folder and database, and pass `env` in rather than changing `process.env`.
- Run vitest as `node_modules/.bin/vitest`. Full suite: three shards at once, `for i in 1 2 3; do node_modules/.bin/vitest run --shard=$i/3 --maxWorkers=8 & done; wait`, with `tsc --noEmit` and `pnpm lint`. All must pass.
- Commit messages end with the session's attribution line.

## Review Focus

1. The start URL is `http://` and redirects to `https://` on the same host: the credentials follow. (Tasks 1, 2)
2. A variable's value ends with a newline, as `$(cat file)`-style setups and some secret stores produce: trailing line breaks are removed; any other control character stops the crawl with the variable named. (Task 1)
3. The secret is rotated or expires between a stop and a resume: the resume stops with a clear message, and the session's queue and pages are unchanged. (Task 4)
4. `--restart` with a bad credential: nothing of the old crawl is deleted. (Task 4)
5. After viewing a staging session, the person types another site at the prompt: that site receives no credentials. (Task 5)

---

### Task 1: The format, and who may receive what

**Files:**
- Create: `src/credentials/spec.ts`, `src/credentials/resolve.ts`, with a test file for each; `src/test-support/certs/` (test CA, server and client certificates valid for 100 years, with a README saying they are only for tests)

**Interfaces:**
- Consumes: `UsageError` (`src/sessions/launch.ts`).
- Produces:
  ```ts
  // spec.ts
  export type ClientCertificate = { cert: string; key: string; passphrase?: string } | { pfx: string; passphrase?: string };
  export interface AuthSpec {
      hosts?: string[];
      headers?: Record<string, string>;
      basicAuth?: { username: string; password: string };
      clientCertificate?: ClientCertificate;
  }
  export type AuthSetting = AuthSpec | { file: string };
  /** Checks the shape; throws UsageError. Paths become absolute, relative to `baseDir`. */
  export function parseAuthSetting(value: unknown, baseDir: string): AuthSetting;
  /** As above, but `{ file }` is refused: a credentials file can't point to another. Errors start with the path. */
  export function readAuthFile(path: string): AuthSpec;
  /** Names of fields holding a secret-looking direct value, e.g. `header Authorization`. */
  export function directSecrets(spec: AuthSpec): string[];
  /** For exports: every header value, password and passphrase that isn't purely a reference becomes `(hidden)`. */
  export function hideDirectValues(auth: AuthSetting): AuthSetting;
  /** `staging-auth.json`, `2 headers, basic auth, client certificate`, or `None`. */
  export function authLabel(auth: AuthSetting | null): string;

  // resolve.ts
  export interface LoadedCertificate { cert?: Buffer; key?: Buffer; pfx?: Buffer; passphrase?: string }
  export class Credentials {
      readonly hasHosts: boolean;
      /** Lines for the log: what goes where, and from which variable. */
      readonly description: string[];
      readonly warnings: string[];
      covers(url: string): boolean;
      /** Lowercase names; basic auth as `authorization`. null when the URL gets none. */
      headersFor(url: string): Record<string, string> | null;
      certificateFor(url: string): LoadedCertificate | null;
      /** Exact https origins the certificate is for. */
      certificateOrigins(): { origin: string; certificate: LoadedCertificate }[];
  }
  /** `startUrl` is null in list mode. Reads files and variables; throws UsageError. */
  export function resolveCredentials(auth: AuthSetting, startUrl: string | null, env?: NodeJS.ProcessEnv): Credentials;
  ```

- [ ] **Step 1: Write the failing tests**
  - `spec.test.ts`:
    - The spec's example parses; `client.pem` with base `/w` becomes `/w/client.pem`. `{ file: 'a.json' }` becomes `{ file: '/w/a.json' }`.
    - Refused, each naming the field and not the value: unknown keys; `file` beside other keys; `cert` without `key`; `pfx` with `cert`; a header name that isn't a token; a value with a line break; each refused header in any case; `Authorization` with `basicAuth`; 21 headers; a `hosts` entry with a path, a wildcard or user info.
    - `directSecrets`: reports `Authorization: Bearer abc`, `Cookie: a=b`, `X-Vercel-Protection-Bypass: x` (whatever the case), a direct password and a direct passphrase. Not `X-Env: staging`, `CF-Access-Client-Id: x`, or values that contain a reference.
    - `hideDirectValues`: keeps `${A}` and `Bearer ${A}`; hides `abc`, `abc${A}` and `X-Env: staging`; leaves hosts, paths, the username and `{ file }` alone.
  - `resolve.test.ts`, with `env` passed in:
    - `Bearer ${TOKEN}` is filled in. An unset variable and an empty one each throw a message naming it. `"abc\n"` gives `abc`; `"a\nb"` throws, naming the variable and not the value.
    - Basic auth `audit` / `pä:ss` gives `Basic ` + base64 of the UTF-8 `audit:pä:ss`.
    - A table for `covers`:

      | start URL | hosts | URL | covered |
      | --- | --- | --- | --- |
      | `https://s.example.com/` | — | `https://s.example.com/x`, `https://www.s.example.com/` | yes |
      | same | — | `http://s.example.com/`, `https://s.example.com:8443/`, `https://api.s.example.com/`, `https://s.example.com.evil.com/` | no |
      | `http://s.example.com/` | — | `https://s.example.com/` | yes |
      | `http://s.example.com:8080/` | — | `https://s.example.com/` | no |
      | `https://s.example.com:8443/` | — | `https://s.example.com/` | no |
      | `https://s.example.com/` | `api.example.com` | `https://api.example.com/` | yes |
      | same | `api.example.com` | `http://api.example.com/`, `https://www.api.example.com/` | no |
      | same | `http://local:8080` | `http://local:8080/` | yes |
      | null | `api.example.com` | `https://api.example.com/` | yes |

    - `startUrl` null without `hosts` throws `A list crawl needs "hosts" in its credentials`.
    - Certificates: PEM and PFX load; a wrong passphrase, a missing file and a key that doesn't match each throw, naming the file. `certificateFor` is null on `http://`.
    - `description` contains `Credentials for https://s.example.com, https://www.s.example.com: CF-Access-Client-Secret (from CF_SECRET)`, and never a value.
    - `warnings`: one for each direct secret when they are in settings, saying it is stored in the crawl database and suggesting `${NAME}` or `--auth <file>`; none for a credentials file, except when its mode lets other users read it (skipped on Windows).

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/credentials`. Expected: FAIL, modules missing.

- [ ] **Step 3: Implement.** `covers` compares exact origins from a set built once. The start URL adds its own origin and that of its `www` twin; when it is `http://` on port 80, also their `https://` origins. Reuse the host helpers of `crawler/scope.ts` by exporting `wwwTwin` and `normalizeHost`. Check a certificate with `tls.createSecureContext`.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat: add a credentials format and the rules for who receives them`

### Task 2: Send them over HTTP, and check access

**Files:**
- Create: `src/credentials/http-client.ts`, `src/credentials/https-fetch.ts`, `src/credentials/check.ts`, with a test file for each
- Modify: `src/test-support/fixture-site.ts` (optional TLS, with `requestCert`)

**Interfaces:**
- Consumes: `Credentials`.
- Produces:
  ```ts
  // http-client.ts: overrides `fetch`, which runs for every hop, after the cookie jar is applied
  export class CredentialHttpClient extends ImpitHttpClient { constructor(credentials: Credentials); }
  // https-fetch.ts: one request over node:https, redirects returned
  export function httpsFetch(request: Request, opts: { certificate: LoadedCertificate; agent: Agent; signal?: AbortSignal }): Promise<Response>;
  // check.ts: null when the site answers, else the message to show
  export function checkAccess(credentials: Credentials, url: string, opts: { userAgent: string; timeoutMs?: number; signal?: AbortSignal }): Promise<string | null>;
  ```

- [ ] **Step 1: Write the failing tests**
  - `http-client.test.ts`, through `ManualRedirectHttpClient` and `fetchCapped` as the crawler uses them:
    - The headers reach the covered host and not a second server (`127.0.0.2`).
    - A robots.txt and a sitemap that redirect from the covered host to the second server, with that redirect allowed: the second server gets no credentials.
    - A `Cookie` header and a cookie set by the server are both sent.
    - The forced user agent still applies, and the first request's time excludes client start-up (`warmUp` still runs).
  - `https-fetch.test.ts`, against a server that requires a client certificate: 200 with it. For the same routes without a certificate requirement, its status, body and content type equal impit's: gzip, brotli, deflate, 301 with `Location`, 404, empty 204, two `Set-Cookie` headers. Aborting the signal rejects. A certificate not signed by a known authority is accepted from the server. Aborting mid-body ends the stream with an error.
  - `check.test.ts`:
    - null for 200, 404 and 500, for a redirect to an uncovered host that isn't Cloudflare's, and after following a covered redirect to a 200.
    - 401 and 403: `staging.example.com answered 403: check the credentials`.
    - A redirect to `https://team.cloudflareaccess.com/cdn-cgi/access/login/…`: the message says to check the service token and that the Access policy's action is Service Auth. That URL is never requested.
    - A certificate the server rejects: the message names the client certificate.
    - Server unreachable: null, so the crawl records the failure as it does today.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/credentials`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** `fetch(request, options)` looks up the request's own URL: uses `httpsFetch` when `certificateFor` gives a certificate, otherwise `super.fetch`. `httpsFetch` sends Chrome-like `accept`, `accept-language` and `accept-encoding: gzip, deflate, br` when absent, decodes with `node:zlib`, keeps connections alive, and sets `rejectUnauthorized: false` as impit does. `checkAccess` follows at most 5 covered hops and treats `EPROTO` and `ERR_SSL_*` as certificate failures only when a certificate applies.

- [ ] **Step 4: Run** `node_modules/.bin/vitest run src/credentials src/crawler/http-client.test.ts src/crawler/fetch-capped.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: send credentials over HTTP and check access first`

### Task 3: Send them from Chromium

**Files:**
- Modify: `src/crawler/renderer.ts`
- Test: `src/crawler/renderer.credentials.test.ts`

**Interfaces:**
- Consumes: `Credentials`.
- Produces: `RendererOptions.credentials?: Credentials`.

- [ ] **Step 1: Write the failing tests** (`requireChromium` first), rendering a page that calls an API, loads an image, and follows redirects:
  - A covered API call, and one that redirects within the host, receive the headers on every hop.
  - A covered URL that redirects to a second server, and direct requests to it: no credentials arrive there, by image or `fetch`.
  - `Cookie` from `auth` and a cookie the API set are both sent.
  - An API on a host listed in `hosts` receives the headers.
  - With a client certificate: the API that requires it answers.
  - `blockAssets` still blocks images, and a script redirect is still reported as `clientRedirect`, with credentials set.
  - Without `credentials`, no DevTools session is opened (spy on `newCDPSession`).

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/crawler/renderer.credentials.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as in the findings above, with the session attached before `page.goto`. `clientCertificates` comes from `certificateOrigins()`. Errors from a context that is closing are ignored. A cross-site iframe has its own target, so its requests get no credentials: say so in a comment and the README.

- [ ] **Step 4: Run** `node_modules/.bin/vitest run src/crawler/renderer`. Expected: PASS, the existing renderer tests included.

- [ ] **Step 5: Commit** `feat: send credentials from the rendering browser`

### Task 4: Settings, sessions and headless

**Files:**
- Create: `src/credentials/prepare.ts` and its test
- Modify: `src/crawler/types.ts`, `src/constants.ts`, `src/config/{parse,files,settings}.ts`, `src/crawler/engine.ts`, `src/sessions/{lifecycle,url-list}.ts`, `src/export/index.ts`, `src/headless/run.ts`, `src/cli.tsx`
- Test: the test files beside them, `src/headless/credentials.test.ts`, `src/build.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  ```ts
  // types.ts: CrawlOptions gains
  auth: AuthSetting | null;          // default null
  // prepare.ts: resolve, then check one URL. Throws UsageError with the message to show.
  export function prepareCredentials(input: {
      auth: AuthSetting | null; startUrl: string; listUrls?: readonly string[];
      userAgent: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal;
  }): Promise<Credentials | null>;
  // settings.ts: resolveSettings gains `authPath: string | undefined`; Settings gains
  authOverride: AuthSetting | null;  // from --auth, for resume and restart
  // lifecycle.ts: RuntimeOverrides gains `auth`
  // engine.ts: EngineCallbacks gains
  credentials?: Credentials | null;
  // url-list.ts
  export function fetchSitemapUrls(url: string, userAgent: string, opts?: { timeoutMs?: number; credentials?: Credentials | null }): Promise<string[]>;
  ```

- [ ] **Step 1: Write the failing tests**
  - Config: `auth` loads from a config file, with its paths relative to that file; `null` is accepted; a saved config loads back equal. `savePersonalConfig` leaves `auth` out. A personal file containing `auth` is refused, with a message pointing to `--config` and `--auth`.
  - `resolveSettings`: `--auth` replaces the config file's `auth`; works for `new`, `resume` and `restart`, headless or not; refused with `--open`, `--sessions` and `--delete-session`; a bad file is reported at start-up.
  - Engine: a session whose options have `auth`, started without `credentials`, refuses to start. With them, the engine's pages, images, robots.txt, sitemaps and renders all carry the headers, and `description` and `warnings` are logged before the first request.
  - `headless/credentials.test.ts`, against a server that requires the two Cloudflare headers and otherwise redirects to a fake `team.cloudflareaccess.com` login URL:
    - `--config` with references, and `--auth`: the site is crawled.
    - Wrong secret: exit 1, the message on stderr, and no session created.
    - Resume after the secret changed in the environment: continues. With the variable unset, the file missing or the secret refused: exit 1, with the session's status, queue and pages unchanged. The same for `--restart`.
    - `--resume` with `--auth`: the session then stores the new file path.
    - List mode with `hosts` crawls and reads a protected `--list` sitemap; without `hosts`, exits 1.
    - **Leak search:** a secret from a variable and one from a file are absent from the bytes of the database and its `-wal`, all exports, a saved config, the debug log, stdout and stderr. A secret written directly in settings warns, crawls, and is absent from exports and all output; the JSON export shows `(hidden)`.
  - `build.test.ts`: `--help` lists `--auth`; `--auth missing.json` exits 1 naming the file.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/config src/credentials src/headless src/sessions src/export src/build.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** `prepareCredentials` runs before `createSession`, `createListSession`, `prepareResume` and `prepareRestart`. In list mode it checks the first listed URL that is covered, and warns when none is. Headless prints `description` on stderr. The engine uses `tuning.innerHttpClient ?? (credentials ? new CredentialHttpClient(credentials) : impit)` for the crawler and for sitemaps, and passes `credentials` to the renderer. If the check fails on a resume or restart, release the lock the CLI took and leave the stored status as it was.

- [ ] **Step 4: Run** the same command, plus `src/crawler/engine`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: crawl with credentials from settings or --auth`

### Task 5: The interface and the docs

**Files:**
- Create: `src/credentials/site.ts` and its test
- Modify: `src/app.tsx`, `src/components/options.tsx`, `src/components/options-mode.ts`, `src/components/prompt.tsx`, `README.md`, `docs/screaming-frog-feature-roadmap.md`
- Test: `src/app.input.test.ts`, and the component tests

**Interfaces:**
- Consumes: `prepareCredentials`, `authLabel`, `Settings.authOverride`.
- Produces:
  ```ts
  // site.ts: credentials stay with the site they were given for. `boundTo` is null until the first crawl.
  export function authForCrawl(input: {
      auth: AuthSetting | null; boundTo: string | null; startUrl: string; isList: boolean; hasHosts: boolean;
  }): { auth: AuthSetting | null; dropped: boolean };
  // prompt.tsx: PromptProps gains
  message?: string;                  // shown under the input until the next key
  ```

- [ ] **Step 1: Write the failing tests**
  - `site.test.ts`: kept for the first crawl, the same host and its `www` twin; dropped for another host; a list crawl keeps them only with `hasHosts`.
  - `app.input.test.ts`, with local servers:
    - `--auth` with a URL: shows `Checking access to <host>…`, then crawls with the headers.
    - Access refused: back at the prompt with the message and the URL still typed; no session is created. Escape during the check returns to the prompt.
    - Viewing a stored session that has `auth`, then crawling another host from the prompt: that server receives no credentials, and the line `Credentials for <first host> are not used for <second host>` appears.
    - Resuming from the sessions screen uses that session's own `auth`. If it is refused, the sessions screen shows the message and the session is unchanged.
    - Options, Requests section: `Credentials: staging-auth.json`, `Credentials: 2 headers, client certificate` or `Credentials: None`. The line can't be selected or edited, and Options still fits 20 rows at 80 columns. `s` saves `auth`; `d` doesn't.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/credentials src/app.input.test.ts src/components`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** A new app state, `checking`, sits between submitting (or launching, or leaving the resume step) and `crawling`, and is skipped when `auth` is null. The `Credentials` object lives in a ref, never in state or props that are logged. Dropping credentials removes them from the app's options for the rest of the run. `FIELDS` and `ALL_FIELDS` cover every option except `auth`.

- [ ] **Step 4: Update the docs.**
  - README: a **Sites that need credentials** section: the format; the two ways to supply it, recommending references; a Cloudflare Access example and an mTLS example; who receives credentials; what is stored; resuming. Also `--auth` in the options table, and a warning about crawling while logged in, with an `exclude` example for logout and delete links. Limits: no form login, digest or proxies; cross-site iframes get no credentials; mTLS crawls don't look like Chrome to bot protection; **not yet tested against real Cloudflare Access**.
  - Roadmap: mark F37 `(done, except form login, digest and proxies)` in the table, heading and phase list, and describe what was built.

- [ ] **Step 5: Run everything** at once. Expected: every test passes, with no type or lint errors.

- [ ] **Step 6: Try it** in a real 80×20 terminal and headless, against a local server that requires the Cloudflare headers and one that requires a client certificate, each with JavaScript rendering on and off.

- [ ] **Step 7: Commit** `feat: crawl with credentials from the interface`
