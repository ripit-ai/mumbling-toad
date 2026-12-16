# Crawl scope: subdomain or domain

Short design (small change). Approved 2026-12-16.

## Intent

The crawler must never send a request to a host outside the crawl's boundary. That covers pages, redirect hops,
meta refreshes and robots.txt. The user picks the boundary the way Screaming Frog does:

- **Subdomain** (default): only the start URL's host.
- **Domain**: any host under the start URL's registered domain.

Out-of-scope URLs are still recorded as links and as redirect targets on their rows. They are never fetched.

This replaces the start-chain "adopt any host" rule and the private-address check. It also closes the open
security finding where a robots.txt fetch followed redirects without any check.

## Goals, non-goals, anti-goals

- Goal: one boundary, enforced at every place a request can be made.
- Goal: the everyday `example.com` → `www.example.com` start redirect keeps working in Subdomain mode.
- Non-goal: Screaming Frog's other scope options (crawl outside the start folder, CDNs, list mode).
- **Anti-goal (user, 2026-12-16):** no private-address, DNS-resolution or DNS-rebinding guards. The tool runs
  against non-prod systems in odd configurations. Containment comes from scope alone.

## Approaches

1. **Enforce the scope in `scope.ts` and have the HTTP client ask it before following a robots.txt redirect
   (chosen).** Every request already passes through `isInternal` / `redirectFollow`. Only robots.txt bypasses
   them, because the client lets the fetch library follow robots.txt redirects automatically.
2. A second host check inside the HTTP client for every request. This duplicates (1) and the two checks could
   drift apart.
3. A boundary based on resolved IP addresses. Ruled out by the anti-goal.

## Decisions

- **The option:** `CrawlOptions.crawlScope: 'subdomain' | 'domain'`, defaulting to `'subdomain'` in
  `DEFAULT_CRAWL_OPTIONS`.
  - It is stored in the session's options JSON and locked on resume, like include/exclude.
  - Saved sessions without it read as `'subdomain'` through the existing defaults merge in `storage/sessions.ts`.
- **Subdomain:** the start host plus its www twin (`www.` added or removed). Comparison is by hostname,
  lowercased, with trailing dots ignored. Ports are ignored, as today. *(User picked www equivalence, option A.)*
- **Domain:** any host whose registered domain (public suffix list, via `tldts`) equals the start host's.
  - If the start host has no registered domain (an IP literal, `localhost`, a bare intranet name), fall back to
    the Subdomain rule.
  - `tldts` becomes a direct dependency. It is already installed through crawlee (7.x).
- **Redirects and meta refresh:** follow a target only if it is in scope and passes the patterns. In the start
  chain, only exclude patterns apply (unchanged).
  - The start chain no longer adopts new hosts. `redirectFollow` returns `follow | skip`. `addScopeHost` and the
    `scopeHost` writes are removed from the engine.
  - A redirect out of scope stays a recorded row with its edge.
- **Saved sessions:** a session's stored `scope_host`, if any, is still added as an in-scope host when it loads,
  so resuming an older crawl behaves as before. The column stays. New crawls never write it.
- **robots.txt:** `ManualRedirectHttpClient` fetches robots.txt with `redirect: 'manual'` and follows up to 5
  hops itself. It follows a hop only when the target is http(s) and in scope, decided by a
  `allowRedirect(url) => boolean` callback that the engine passes in.
  - A refused redirect, or a 6th hop, is returned as a 404 response, which crawlee reads as "no robots.txt"
    (allow all).
- **Removed:** `isPrivateHost` and its helpers, and the private-host clause in `redirectFollow`, along with their
  tests.
- **UI:** an Options screen field "Crawl scope" that cycles Subdomain/Domain with ←/→. It is editable for new
  crawls and locked on resume and restart, the same as include/exclude. The session details or status bar shows
  the scope.
  - *My call:* no `--scope` CLI flag, because no other crawl option has one. They are all set in the Options
    screen.
- **CSV and storage:** no schema change.
- **Docs:** a README "Crawl scope" section; remove the private-address wording from Known limitations.

## Tests that pin it

- `isInternal` for both modes:
  - Subdomain: www twin in; sibling subdomain out; other domain out.
  - Domain: siblings in; `example.co.uk` vs `other.co.uk` kept apart; IP/localhost start falls back to the exact
    host.
- Engine, start redirect:
  - `example.com` → `www.example.com` is crawled in Subdomain mode.
  - `example.com` → `shop.example.com` gives one redirect row and no further requests in Subdomain mode, and is
    crawled in Domain mode.
  - A start redirect to another domain makes no request to that domain.
- Engine, robots.txt: a robots.txt that redirects off-scope makes no request to the target and the crawl
  proceeds as allow-all. An in-scope robots.txt redirect (http → https, or to www) is honoured.
- A saved session with no `crawlScope` and a stored `scope_host` resumes with both hosts in scope.
- Options screen: the field cycles, and is locked on resume.

## Left to the builder

Exact UI placement of the scope readout, helper names, and how the www-twin and registered-domain checks are
factored inside `scope.ts`.
