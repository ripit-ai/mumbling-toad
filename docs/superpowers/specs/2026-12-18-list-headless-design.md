# List mode (F19) and headless mode (F20)

Approved in conversation on 2026-12-18 (recap of my proposal, then "good continue without further approvals").

## Why

- **List mode**: check exactly a given set of URLs — a migration redirect map, a client's URL list, URLs from
  Search Console — without crawling the site around them.
- **Headless mode**: run a crawl from cron or CI with no TUI: export chosen reports and exit with a code a
  pipeline can act on.

## Goals

### List mode

- Sources: `--list <file>`, `--list -` (stdin; headless only, since the TUI reads keys from stdin),
  `--list <http(s) URL of a sitemap>` (its URLs, indexes followed), and in the TUI start prompt the path of an
  existing file.
- Parsing: one URL per line; blank lines and lines starting with `#` skipped; surrounding whitespace trimmed;
  only http(s) URLs kept (others counted as invalid); duplicates (by canonical URL) dropped; at most 1,000,000
  URLs (the rest counted, not kept). The counts are reported (TUI console / headless stderr).
- Crawl: every listed URL in list order at depth 0, whatever its host; no links or canonical targets queued;
  each listed URL's redirect chain (redirects, meta refresh, JS redirects) followed to its end, across hosts,
  every hop a row; images on crawled pages checked when on a listed host; robots.txt respected per host as
  usual; sitemaps not read; include/exclude patterns, crawl scope and Max Depth don't apply; Max Pages applies.
- Sessions: a list session records `mode = 'list'`, its source (file name, `stdin`, or the sitemap URL) and
  the list itself (so restart re-crawls the same list). `--sessions` shows `list: <source> (<n> URLs)` in
  place of the start URL. Resume works as for any session.
- Analysis: link-graph results are skipped in list mode — no link score, and no `arch-orphan`,
  `arch-single-inlink`, `canonical-unlinked` or `sitemap-orphan` issues.

### Headless mode

- `--headless`, or automatically when stdout is not a terminal and a crawl or export was asked for.
- Works with a URL, `--list`, `--resume <id>`, `--restart <id>`; `--open <id>` with `--headless` only exports.
- Progress: one line on stderr every 5 seconds: `pages 812 · queued 4,120 · errors 3 · 14/s`; warnings and
  errors from the engine log on stderr as they happen. At the end a summary on stdout: session id, pages by
  status class (2xx/3xx/4xx/5xx/no response), issues by priority (type `issue` only), export paths.
- `--config <file.json>`: any subset of CrawlOptions, checked (known keys, types, ranges) before anything is
  written; unknown keys or bad values are a usage error. `--max-pages <n>` overrides it.
- `--export <list>`: comma-separated from `pages,issues,images,sitemaps,xml-sitemap,broken-links,redirects,
  issues-summary`, written after the analysis to `--output-dir <dir>` (default: current directory; must exist).
- Exit codes: 0 finished; 1 usage error or failed crawl; 2 `--fail-on high|medium|low` matched (a page has an
  issue of type `issue` at or above that priority); 130 interrupted (SIGINT/SIGTERM stop the crawl; the
  session is `stopped` and resumable).
- Headless-only flags (`--export`, `--output-dir`, `--fail-on`, `--config`, `--max-pages`) without headless
  are a usage error (they would be silently ignored by the TUI).

## Non-goals

- A scheduler, emailing results, notifications.
- "Fail on new 404s": needs comparing crawls (F21).
- Pasting URLs into the TUI.
- Machine-readable (JSON) summary output.

## Constraints

- Tests run in the Linux copy; no live crawls; no long-running app runs.
- Memory: lists are read in full (1,000,000 URLs at most) before the session is created, then written to the
  database in batches; the engine seeds the queue from the database in batches of 1,000.
- Nothing outside the listed URLs, their redirect hops and their images is requested.

## Approaches considered

1. **List as a seed set on the existing engine (chosen).** A session mode, a stored list, engine branches for
   seeding, link queueing and redirect admission. Reuses storage, analysis, exports, resume.
2. Separate list crawler. Duplicates the engine; rejected.
3. List mode as Max Depth 0 plus a wide scope. Can't follow cross-host redirect chains (crawlee drops redirect
   targets past Max Depth) and would still read sitemaps; rejected.

For headless: a runner module driving `CrawlEngine` directly with its callbacks (the engine has no UI
dependency); the TUI is untouched. Rejected: rendering Ink to a dummy stream.

## Decided

- Storage: migration 7 — `sessions.mode TEXT NOT NULL DEFAULT 'spider'`, `sessions.list_source TEXT`,
  `list_urls(session_id, position, url, PK(session_id, position)) WITHOUT ROWID`, cascade/cleared with the
  session.
- A list session's `start_url` is its first URL (the crawl scope's start host); its scope's internal hosts
  are every listed URL's host.
- Seeds carry `userData.listChain = true`; their redirect hops keep it. Redirect admission for a list chain:
  follow any http(s) target. Hops are queued one level deeper (the depth column shows the hop count).
- Shared export dispatch: one `exportChoice(store, id, choice, domain, outDir)` used by the app's E menu and
  headless.

## Left to the builder

Message wording, progress line formatting details, module layout within `src/sessions` and `src/headless`.
