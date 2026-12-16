# Crawl Scope Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every request the crawler makes stays inside a user-chosen boundary: the start URL's subdomain (default, www twin included) or its registered domain.

**Architecture:** `src/crawler/scope.ts` owns the boundary (`isInternal` by mode). The engine already routes every link, redirect hop and meta refresh through it; the start chain's host adoption and the private-address check go away. robots.txt, the one fetch that bypasses scope today, gets manual redirect handling in `ManualRedirectHttpClient`, asking the engine's scope before each hop.

**Tech Stack:** TypeScript, crawlee 4 CheerioCrawler, impit (`@crawlee/impit-client`), `tldts` 7.x (public suffix list), Ink 6, vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-crawl-scope-design.md`

## Global Constraints

- `CrawlOptions.crawlScope: 'subdomain' | 'domain'`, default `'subdomain'` in `DEFAULT_CRAWL_OPTIONS`.
- Subdomain = start host or its www twin (`www.` prefix added or removed). Host comparison: lowercased, trailing dots stripped, port ignored.
- Domain = `tldts.getDomain(host)` equal to the start host's; when the start host has no registered domain (`getDomain` returns null: IP literal, `localhost`, single-label name) the Subdomain rule applies.
- A stored session `scopeHost` (legacy) is still treated as in scope. New crawls never write `scopeHost`.
- No private-address, DNS-resolution or DNS-rebinding checks anywhere (user anti-goal). Remove `isPrivateHost`.
- robots.txt: at most 5 redirect hops followed; a hop is followed only if http(s) and allowed; refusal or a 6th hop → a synthetic 404 response.
- Existing invariants hold: never pass `maxRequestsPerCrawl`; sanitize crawled strings before terminal render; scope locked on resume/restart.
- `tldts` added to `dependencies` at the version already in the lockfile (7.6.8). No other new dependencies.
- Gates at the end: all tests pass; `tsc` error count ≤ 3 and lint ≤ 14 (baseline); `pnpm build` succeeds.

## Review Focus

1. A start URL on a bare IP or `localhost` in Domain mode: must fall back to that exact host, not crawl nothing or everything.
2. `example.co.uk` style public suffixes: Domain mode must not treat `other.co.uk` as the same domain.
3. A start URL that is itself `www.` redirecting to the apex (reverse twin): crawled in Subdomain mode.
4. Resuming a pre-existing session (no `crawlScope` in its JSON, a stored `scopeHost` on another host): resumes with both hosts in scope and no crash.
5. robots.txt redirect loops (A → B → A …) on the same host: stop at 5 hops and crawl as allow-all, no hang.

Each has a test in the owning task below.

---

### Task 1: Scope modes in `scope.ts` and the engine

**Files:**
- Modify: `src/crawler/types.ts` (add `crawlScope` to `CrawlOptions`), `src/constants.ts` (default), `src/crawler/scope.ts`, `src/crawler/engine.ts` (`admitRedirect`, `createScope` call, `EngineTuning`), `package.json` + `pnpm-lock.yaml` (`tldts`)
- Create: `src/test-support/host-map-client.ts`
- Test: `src/crawler/scope.test.ts`, `src/crawler/engine.redirects.test.ts`, new `src/crawler/engine.crawl-scope.test.ts`

**Interfaces:**
- Produces: `type CrawlScope = 'subdomain' | 'domain'` (exported from `types.ts`); `createScope(startUrl, options, scopeHost, warn?)` unchanged signature, `Scope` gains `mode: CrawlScope` and `startHost: string`; `isInternal(url, scope): boolean` (mode-aware); `redirectFollow(target, scope, chain: { startChain: boolean }): 'follow' | 'skip'`; `EngineTuning.innerHttpClient?: IHttpClient` (test seam, passed as the first argument of `ManualRedirectHttpClient`).
- Removes: `addScopeHost`, `isPrivateHost` (and its IPv4/IPv6 helpers), the `'adopt'` result, the engine's `scopeHost` write.

- [ ] **Step 1: Add `tldts`**

Run: `pnpm add tldts@7.6.8` — Expected: `package.json` dependencies list `"tldts": "7.6.8"` (match the repo's pinning style), lockfile unchanged otherwise.

- [ ] **Step 2: Write failing unit tests in `scope.test.ts`**

Replace the `isPrivateHost` describe and the adopt/private `redirectFollow` cases. New cases (scope built with `createScope(start, { ...DEFAULT_CRAWL_OPTIONS, crawlScope }, scopeHost)`):

```ts
describe('isInternal: subdomain mode', () => {
  it('includes the start host and its www twin, either direction', () => {
    const s = scopeFor('https://example.com/', 'subdomain');
    expect(isInternal('https://www.example.com/x', s)).toBe(true);
    expect(isInternal('https://EXAMPLE.com./x', s)).toBe(true);
    expect(isInternal('http://example.com:8080/x', s)).toBe(true);
    const w = scopeFor('https://www.example.com/', 'subdomain');
    expect(isInternal('https://example.com/', w)).toBe(true);
  });
  it('excludes sibling subdomains and other domains', () => {
    const s = scopeFor('https://example.com/', 'subdomain');
    expect(isInternal('https://shop.example.com/', s)).toBe(false);
    expect(isInternal('https://www.www.example.com/', s)).toBe(false);
    expect(isInternal('https://example.org/', s)).toBe(false);
  });
  it('still treats a stored legacy scopeHost as internal', () => {
    expect(isInternal('https://cdn.other.net/', scopeFor('https://example.com/', 'subdomain', 'cdn.other.net'))).toBe(true);
  });
});

describe('isInternal: domain mode', () => {
  it('includes every host under the registered domain', () => {
    const s = scopeFor('https://www.example.com/', 'domain');
    for (const h of ['example.com', 'shop.example.com', 'a.b.example.com']) expect(isInternal(`https://${h}/`, s)).toBe(true);
    expect(isInternal('https://example.org/', s)).toBe(false);
    expect(isInternal('https://notexample.com/', s)).toBe(false);
  });
  it('respects public suffixes', () => {
    const s = scopeFor('https://shop.example.co.uk/', 'domain');
    expect(isInternal('https://www.example.co.uk/', s)).toBe(true);
    expect(isInternal('https://other.co.uk/', s)).toBe(false);
  });
  it('falls back to the subdomain rule when the start host has no registered domain', () => {
    expect(isInternal('http://127.0.0.2/', scopeFor('http://127.0.0.1:3000/', 'domain'))).toBe(false);
    expect(isInternal('http://127.0.0.1:9/', scopeFor('http://127.0.0.1:3000/', 'domain'))).toBe(true);
    expect(isInternal('http://foo.localhost/', scopeFor('http://localhost/', 'domain'))).toBe(false);
    expect(isInternal('http://intranet/', scopeFor('http://intranet/', 'domain'))).toBe(true);
  });
});

describe('redirectFollow', () => {
  // keep: follows internal target passing patterns; skips external target outside the start chain;
  //       exclude applies in the start chain; include never applies in the start chain.
  it('skips an out-of-scope target even in the start chain (no host adoption)', () => {
    expect(redirectFollow('https://shop.example.com/', scopeFor('https://example.com/', 'subdomain'), { startChain: true })).toBe('skip');
  });
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `pnpm vitest run src/crawler/scope.test.ts` — Expected: FAIL (www twin / domain cases false, `crawlScope` unknown).

- [ ] **Step 4: Implement in `scope.ts`, `types.ts`, `constants.ts`**

Normalize hosts with one helper (lowercase, strip trailing dots, strip `[]`). `isInternal`: normalized host ∈ legacy hosts set, or equals start host / www twin, or (domain mode and the start host has a registered domain) `getDomain(host) === startDomain`. Compute `startDomain` once in `createScope` (`getDomain(host, { allowPrivateDomains: false })`; treat IP literals as no domain — `tldts` `isIp` / `getDomain` returning null). Delete `addScopeHost`, `isPrivateHost` and helpers, and the `startHost` field of `redirectFollow`'s `chain` argument.

- [ ] **Step 5: Run unit tests to verify they pass**

Run: `pnpm vitest run src/crawler/scope.test.ts` — Expected: PASS.

- [ ] **Step 6: Engine wiring**

In `engine.ts`: `admitRedirect` returns `redirectFollow(target, this.scope, { startChain }) === 'follow'` and never writes `scopeHost`; drop the `addScopeHost` import. Add `innerHttpClient?: IHttpClient` to `EngineTuning` (doc: "Test seam: the client ManualRedirectHttpClient wraps. Default impit.") and pass `this.tuning.innerHttpClient` to `new ManualRedirectHttpClient(...)`. Update the stale spec-5.5a comment.

- [ ] **Step 7: Host-map test client**

`src/test-support/host-map-client.ts`: `export class HostMapClient implements IHttpClient` — constructor `(map: Record<string, string>, inner = new ImpitHttpClient())` mapping a hostname (e.g. `www.example.test`) to a fixture base URL. `sendRequest` rewrites the request URL to the fixture origin, adds header `x-test-host: <original host>`, forwards `options` and `redirect` mode, and returns a response whose `url` is the original URL (rewrite it back with `ResponseWithUrl` if the fixture origin leaks; Location headers are left as sent). Unmapped hosts throw `Error('unmapped host <h>')` so a test fails loudly if the crawler requests one. Records every requested original URL in `requested: string[]`.

- [ ] **Step 8: Write failing engine tests `engine.crawl-scope.test.ts`**

Build on `HostMapClient` with `.test` hostnames and one fixture site whose routes branch on `req.headers['x-test-host']`. Cases (each asserts on `client.requested` and stored rows):
- `subdomain: example.test → www.example.test start redirect is crawled` (redirect row for apex, www pages fetched, links on www followed).
- `subdomain: www.example.test → example.test (reverse twin) is crawled`.
- `subdomain: start redirect to shop.example.test gives one redirect row and no request to shop`.
- `domain: start redirect to shop.example.test is crawled, and links to blog.example.test are fetched`.
- `start redirect to other.test makes no request to other.test in either mode` (unmapped host would throw → no `other.test` in `requested`).
- `a link to an out-of-scope host is stored as an external edge and never requested`.
- `resume of a session with no crawlScope in options_json and a stored scope_host keeps both hosts in scope`: create the session, then `UPDATE sessions SET options_json = <json without crawlScope>, scope_host = 'legacy.test'` via the store's db, start with `'resume'`-equivalent path used by existing resume tests, assert `legacy.test` links are fetched and `session.options.crawlScope === 'subdomain'`.

- [ ] **Step 9: Update `engine.redirects.test.ts`**

`adopts the start URL redirect host as the scope host` → rewrite as `does not follow a start redirect to another host (localhost → 127.0.0.1)`: one redirect row, `/linked` not fetched, `session.scopeHost` null. Rewrite `follows the start URL redirect to another host even when include patterns do not match it` and `follows a multi-host start chain past include patterns…` to use `HostMapClient` with an apex → www chain (`example.test` → `www.example.test/hop` → `www.example.test/`) so they keep proving include patterns never block the start chain; this also removes the 127.0.0.2 macOS failure. `applies exclude patterns to a start-chain redirect target` keeps its intent (assert not fetched; drop "host not adopted" wording).

- [ ] **Step 10: Run the engine tests**

Run: `pnpm vitest run src/crawler` — Expected: PASS.

- [ ] **Step 11: Commit**

```bash
git add package.json pnpm-lock.yaml src/crawler src/constants.ts src/test-support/host-map-client.ts
git commit -m "feat(scope): limit crawls to the start subdomain or registered domain"
```

### Task 2: robots.txt redirects stay in scope

**Files:**
- Modify: `src/crawler/http-client.ts`, `src/crawler/engine.ts` (client construction)
- Test: `src/crawler/http-client.test.ts`, `src/crawler/engine.crawl-scope.test.ts`

**Interfaces:**
- Consumes: `isInternal(url, scope)` from Task 1; `HostMapClient` from Task 1.
- Produces: `ManualRedirectHttpClientOptions.allowRedirect?: (url: string) => boolean` — robots.txt redirect policy; default (absent) allows a hop only to the same hostname as the original robots.txt request. Exported `MAX_ROBOTS_REDIRECTS = 5`.

- [ ] **Step 1: Write failing tests in `http-client.test.ts`**

Replace `follows a redirected robots.txt (robots fetch is not manual-redirect)` with:
- `follows a same-host robots.txt redirect (default policy) and applies its rules`.
- `refuses a robots.txt redirect the policy rejects: the target is never requested and the crawl allows everything` — second fixture site as the target, `allowRedirect: () => false`; assert zero requests to it and the Disallowed page fetched.
- `refuses a non-http(s) robots.txt Location`.
- `stops after 5 robots.txt redirect hops (same-host loop /robots.txt → /r1 → /robots.txt …) and allows everything` — assert ≤ 6 requests to the site for robots paths and the crawl completes.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run src/crawler/http-client.test.ts` — Expected: FAIL (redirect followed automatically).

- [ ] **Step 3: Implement**

Drop the pass-through redirect mode: robots.txt fetches also send `redirect: 'manual'`. When the response is 3xx with a Location and the request was a robots.txt fetch, resolve the Location against the current URL (`resolveHttpUrl` from `handle-response.ts` or equivalent: http(s) only, credentials stripped), check the policy, cancel the body, and loop with a new `Request` (same headers, same `options`) up to `MAX_ROBOTS_REDIRECTS`. On refusal or exhaustion return `new ResponseWithUrl('', { status: 404, url: <last url> })`. robots.txt responses are otherwise returned unshimmed, as today. Engine passes `allowRedirect: (url) => isInternal(url, this.scope)`.

- [ ] **Step 4: Engine test**

Add to `engine.crawl-scope.test.ts`: `robots.txt redirecting to other.test is not followed; the crawl proceeds as allow-all` and `robots.txt redirecting http→www (in scope) is honoured: its Disallow applies`.

- [ ] **Step 5: Run tests**

Run: `pnpm vitest run src/crawler` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/crawler
git commit -m "fix(robots): follow robots.txt redirects manually and only within the crawl scope"
```

### Task 3: Options field, docs

**Files:**
- Modify: `src/components/options.tsx`, `README.md`, `docs/screaming-frog-feature-roadmap.md`
- Test: `src/components/options-mode.test.ts` (or a new `options.test.tsx` if field behaviour needs ink-testing-library, matching how existing component tests are written)

**Interfaces:**
- Consumes: `CrawlScope`, `crawlScope` option from Task 1.

- [ ] **Step 1: Write failing tests**

- `Crawl scope field shows "Subdomain" by default and ←/→ or Enter toggles to "Domain"` (edit mode).
- `Crawl scope is not editable in runtime-only mode (resume/restart)` — via `editableFields('runtime-only')` not containing `crawlScope`, and a render check that ←/→ leaves it unchanged.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run src/components` — Expected: FAIL.

- [ ] **Step 3: Implement**

Add a field type `'choice'` (or reuse a small switch) with label `Crawl scope`, placed directly above `Include patterns (regex)`, displaying `Subdomain` / `Domain` plus a dim hint (`www twin included` / `all subdomains of <registered domain>` is optional — keep to the label if width is tight). ←/→ and Enter toggle when editable. Locked rendering reuses the existing locked style. Scope readout: the Options screen is the readout (shown locked on resume); no sidebar change.

- [ ] **Step 4: Docs**

README: a "Crawl scope" section (two modes, www twin rule, public suffix handling, IP/localhost fallback, out-of-scope URLs recorded but never requested, robots.txt redirects held to scope, older sessions open as Subdomain). Remove private-address/host-adoption wording from Redirects and Known limitations. Roadmap: mark the crawl-scope item done (add a line under Tier 0 if no item exists).

- [ ] **Step 5: Run gates**

Run: `pnpm test && pnpm exec tsc --noEmit; pnpm lint; pnpm build` — Expected: all tests pass, tsc ≤ 3 errors, lint ≤ 14, build succeeds.

- [ ] **Step 6: Commit**

```bash
git add src/components README.md docs/screaming-frog-feature-roadmap.md
git commit -m "feat(options): add the crawl scope setting and document it"
```
