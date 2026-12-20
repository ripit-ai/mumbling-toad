# Screaming Frog features worth bringing to MumblingToad

_December 2026. Compared against Screaming Frog SEO Spider 25.x._

Screaming Frog SEO Spider is the reference tool for technical SEO crawling. This document lists the Screaming Frog features that would add the most value to MumblingToad, ranks them, and sketches how each would fit the current architecture (Crawlee 4 `CheerioCrawler` + Ink TUI). It is a planning aid for deciding what to build next, not a spec.

## Contents

1. [Summary](#1-summary)
2. [Where MumblingToad is today](#2-where-mumblingtoad-is-today)
3. [How features were ranked](#3-how-features-were-ranked)
4. [Feature overview table](#4-feature-overview-table)
5. [Tier 0: Foundations](#5-tier-0-foundations)
6. [Tier 1: Core audit features](#6-tier-1-core-audit-features)
7. [Tier 2: High-value additions](#7-tier-2-high-value-additions)
8. [Tier 3: Later, or heavier lifts](#8-tier-3-later-or-heavier-lifts)
9. [Not recommended](#9-not-recommended)
10. [Suggested roadmap](#10-suggested-roadmap)
11. [Architecture changes these features need](#11-architecture-changes-these-features-need)
12. [Sources](#12-sources)

## 1. Summary

MumblingToad already does the first thing Screaming Frog does: it crawls a site and shows per-page status, title, H1, meta description, canonical, word count and indexability. Most of what makes Screaming Frog useful in an audit sits on top of that. It records the **link graph** (who links to what), keeps **redirects as their own rows**, and runs an **issues engine** that turns raw data into a prioritized list of problems.

The recommendations, in order:

1. ~~**Fix the foundations first.** Three options in the Options screen (depth, robots.txt, User-Agent) are shown but not applied. Redirects are followed silently, so a 301 shows up as the 200 of its destination. Nothing records which page linked to which.~~ (done)
2. **Build the link graph and an issues view.** Together they unlock broken-link sources, redirect chains, crawl depth, orphan detection and most of Screaming Frog's 300+ issue checks.
3. **Broaden the per-page checks.** Title and description length, duplicates, heading structure, canonical problems, directives, URL hygiene and security headers are mostly cheap once the data is collected.
4. **Add the workflows that make it a daily tool.** XML sitemap auditing, list mode, a headless CLI mode, saved crawls and crawl comparison, custom extraction.
5. **Leave the heavy items until later.** JavaScript rendering, Google API integrations, accessibility and AI features are valuable but each needs a browser, credentials or a paid API.

## 2. Where MumblingToad is today

### What it does

| Area | Current capability |
| --- | --- |
| Crawling | Same-hostname crawl from one start URL with `CheerioCrawler`. Concurrency, request delay, max pages, crawl depth, robots.txt (with its own User-Agent token), the User-Agent header and include/exclude URL patterns are configurable. Redirects are not followed blindly: every hop is a row. After a natural finish a post-crawl analysis phase builds redirect chains and inlink counts (`a` re-runs it). Pause/resume. Every crawl is a session in a SQLite database (`node:sqlite`): pages and the request queue are written as the crawl runs, so sessions can be resumed, restarted, reopened read-only or deleted (`--sessions`, `--resume`, `--restart`, `--open`, `--delete-session`). |
| Per-page data | URL, final URL, status code, title, first H1, meta description, canonical href, word count, response time, content type, crawl depth, redirect target and type, outlinks, inlinks and unique inlinks. Every page's links (hyperlinks, canonical, redirect and meta refresh edges) are stored as a link graph. |
| Indexability | Every matching reason: `noindex` meta, `X-Robots-Tag: noindex`, canonical mismatch, 4xx/5xx status, redirect, blocked by robots.txt, non-HTML, no response. |
| Statistics | Pages crawled/queued, errors, rate, average response time, indexable counts, status code classes, content types. |
| UI | Live table with horizontal column scrolling, follow mode, page detail view, stats sidebar (toggle with `s`), console panel, mouse support. |
| Export | CSV (19 columns, including canonical, fetch status, crawl depth, redirect target and type, and link counts) and JSON (`{ session, stats, pages }`), streamed from the database. |

### Known gaps that affect the recommendations

None remain from the original list. Tier 0 (F1–F5) closed them: the depth, robots.txt and User-Agent options are applied, every redirect hop is a row, the link graph is stored, every matching indexability reason is recorded, and a post-crawl analysis phase computes redirect chains and inlink counts.

## 3. How features were ranked

Each feature was scored on three things:

- **Audit value.** How often the feature finds real, actionable problems on typical sites, and how central it is to a standard technical SEO audit.
- **Fit.** How naturally it fits an HTTP-only crawler with a terminal UI. Features that need a browser, OAuth or graphics fit poorly.
- **Effort.** S = a few hours to a day, M = a few days, L = a week or more, or new infrastructure.

Dependencies matter more than individual scores. The link graph and an issues engine come first because about half of the later features are cheap once those exist.

## 4. Feature overview table

| # | Feature | Screaming Frog equivalent | Tier | Effort | Depends on |
| --- | --- | --- | --- | --- | --- |
| ~~F1~~ | ~~Apply depth, robots.txt and User-Agent options~~ (done) | ~~Spider config: limits, robots.txt, user-agent~~ | 0 | S | — |
| ~~F1a~~ | ~~Respect meta robots and nofollow links~~ (done) | ~~Spider > Crawl > Follow Internal "nofollow"; Respect Nofollow~~ | 0 | S | F1 |
| ~~F2~~ | ~~Include/exclude URL patterns~~ (done) | ~~Configuration > Include / Exclude~~ | 0 | S | — |
| ~~F2a~~ | ~~Crawl scope: subdomain or registered domain~~ (done) | ~~Spider > Crawl > Crawl All Subdomains~~ | 0 | S | — |
| ~~F3~~ | ~~Record every redirect hop~~ (done) | ~~Response Codes tab, Redirect Chains report~~ | 0 | M | — |
| ~~F4~~ | ~~Link graph (inlinks/outlinks)~~ (done) | ~~Inlinks / Outlinks lower-window tabs, All Inlinks export~~ | 0 | M | — |
| ~~F5~~ | ~~Post-crawl analysis phase~~ (done) | ~~Crawl Analysis~~ | 0 | M | F4 |
| ~~F6~~ | ~~Issues view with priorities~~ (done, except per-issue overrides → F33) | ~~Issues tab, configurable issues (v25)~~ | 1 | M | F5 |
| ~~F7~~ | ~~Response code and redirect issues~~ (done) | ~~Response Codes tab and filters~~ | 1 | S | F3, F4 |
| ~~F8~~ | ~~Broken links with source pages~~ (done) | ~~Client Error (4xx) inlinks, Broken Links report~~ | 1 | S | F4 |
| ~~F9~~ | ~~Page title and meta description checks~~ (done) | ~~Page Titles, Meta Description tabs~~ | 1 | S | F5 |
| ~~F10~~ | ~~Heading checks (H1, H2)~~ (done, except the heading outline and skipped-levels check) | ~~H1, H2 tabs~~ | 1 | S | F5 |
| ~~F11~~ | ~~Canonical checks~~ (done) | ~~Canonicals tab~~ | 1 | S | F4, F5 |
| ~~F12~~ | ~~Full directives parsing~~ (done) | ~~Directives tab~~ | 1 | S | — |
| ~~F13~~ | ~~Crawl depth and internal link counts~~ (done) | ~~Crawl Depth, Inlinks columns, Link Score~~ | 1 | S | F4 |
| ~~F14~~ | ~~URL hygiene checks~~ (done) | ~~URL tab~~ | 1 | S | — |
| ~~F15~~ | ~~Security checks~~ (done) | ~~Security tab~~ | 1 | S | — |
| ~~F16~~ | ~~Filtering, search and views in the TUI~~ (done, except the Links and Sitemaps views) | ~~Tab filters, search box~~ | 1 | M | — |
| ~~F17~~ | ~~Better exports~~ (done, except filename patterns and output folder → F33) | ~~Export, Bulk Export, Reports~~ | 1 | S | F4, F6 |
| ~~F18~~ | ~~XML sitemap audit~~ (done) | ~~Sitemaps tab, Crawl Analysis~~ | 2 | M | F5 |
| ~~F19~~ | ~~List mode~~ (done) | ~~Mode > List~~ | 2 | S | — |
| ~~F20~~ | ~~Headless CLI mode~~ (done) | ~~Command-line interface, scheduling~~ | 2 | M | F17 |
| ~~F21~~ | ~~Save, reopen and compare crawls~~ (done) | ~~Database storage, Compare mode, Auto Compare (v24)~~ | 2 | L | F25 |
| ~~F22~~ | ~~Duplicate and thin content~~ (done) | ~~Content tab: exact/near duplicates, low content~~ | 2 | M | F5 |
| ~~F23~~ | ~~Image checks~~ (done, except background images and rendered-size checks) | ~~Images tab~~ | 2 | M | F4 |
| ~~F24~~ | ~~Custom search and extraction~~ (done, except XPath) | ~~Custom Search, Custom Extraction~~ | 2 | M | — |
| ~~F25~~ | ~~Disk-backed crawl storage~~ (done) | ~~Database storage mode~~ | 2 | L | — |
| ~~F26~~ | ~~Hreflang checks~~ (done, except hreflang in XML sitemaps) | ~~Hreflang tab~~ | 2 | M | F5 |
| ~~F27~~ | ~~Structured data extraction~~ (done; validation left to Google's Rich Results Test, RDFa out of scope) | ~~Structured Data tab~~ | 2 | M | — |
| ~~F28~~ | ~~Social meta tags~~ (done, except og:image size checks) | ~~Social tab (v25)~~ | 2 | S | — |
| ~~F29~~ | ~~Uncrawlable links~~ (done) | ~~Find Uncrawlable Links (v24)~~ | 2 | S | F4 |
| ~~F30~~ | ~~Auto throttle~~ (done) | ~~Auto Throttle Crawl Rate (v25)~~ | 2 | S | — |
| ~~F31~~ | ~~Page size and response time issues~~ (done) | ~~Response Times, page size columns~~ | 2 | S | — |
| F33 | JSON configuration file (part 1 done: personal settings and config files; issue settings and export settings left) | JSON Config (v25) | 2 | S | — |
| ~~F34~~ | ~~JavaScript rendering~~ (done) | ~~Rendering: JavaScript, JavaScript tab~~ | 3 | L | — |
| F35 | Google Search Console, GA4, PageSpeed | API Access | 3 | L | F25 |
| F36 | Accessibility checks | Accessibility tab (axe) | 3 | L | F34 |
| F37 | Authentication, custom headers, cookies | Authentication, HTTP Header config | 3 | M | — |
| F38 | Link position classification | Link Positions | 3 | M | F4 |
| F39 | Site structure view | Visualisations, crawl tree | 3 | M | F4 |
| F40 | Spelling and grammar | Spelling & Grammar | 3 | M | — |
| F41 | AI features: embeddings, similarity, prompts | Embeddings, semantic similarity (v22), AI integrations | 3 | L | F22 |
| F42 | MCP server | SEO Spider MCP (v24) | 3 | M | F20 |
| F43 | Segments | Segments | 3 | M | F16 |

## 5. Tier 0: Foundations

These aren't flashy, but most later features depend on them, and some fix things that are wrong today.

### ~~F1. Apply the depth, robots.txt and User-Agent options~~ (done)

**Screaming Frog:** crawl depth limit, robots.txt respect/ignore/report, configurable user-agent with presets (Googlebot, Bingbot, etc.).

**Why:** These are already shown in the Options screen, so users assume they work. Ignoring robots.txt can get the crawler blocked and is impolite to site owners.

**How it fits:** Crawlee 4 supports all three directly:

- `maxCrawlDepth` on the crawler options (0 = start URL only).
- `respectRobotsTxtFile: { userAgent }` skips disallowed URLs, including those found by `enqueueLinks`.
- A `preNavigationHooks` entry that sets the `User-Agent` header, or a session fingerprint, for the configured value.

Use `onSkippedRequest` to record URLs skipped for robots.txt, so they can be listed as "Blocked by robots.txt" (Screaming Frog reports these as their own response category). Add user-agent presets to Options.

**Effort:** S.

### ~~F1a. Respect meta robots~~ (done)

**Screaming Frog:** "Respect Nofollow" and "Follow Internal/External nofollow" (nofollow links aren't followed by default).

**Done:** `CrawlOptions.respectMetaRobots` (default on, Options > Requests). A page whose meta robots (`robots` or our robots.txt token) or `X-Robots-Tag` (un-prefixed, or prefixed with our token) says `nofollow`/`none` queues none of its links, and `rel` `nofollow`/`sponsored`/`ugc` links aren't queued; edges are still recorded. Redirects, meta refreshes and JavaScript redirects are followed regardless. Indexability's noindex checks use the same parser, so `googlebot: noindex` no longer marks a page non-indexable for MumblingToad.

### ~~F2. Include/exclude URL patterns~~ (done)

**Screaming Frog:** regex include and exclude lists, applied to discovered URLs. Version 25 added excluding links based on their link path (for example, links in a navigation block).

**Why:** Essential on large sites to skip faceted navigation, calendars, search results, or to audit one section (`/blog/`).

**How it fits:** `enqueueLinks({ include, exclude })` takes glob or regex patterns in Crawlee 4. Store patterns in `CrawlOptions` and expose a list editor in Options.

**Effort:** S.

### ~~F2a. Crawl scope~~ (done)

**Screaming Frog:** crawls only the start subdomain by default; "Crawl All Subdomains" widens it to the whole domain.

**Done:** `CrawlOptions.crawlScope` is `subdomain` (start host plus its www twin, the default) or `domain` (every host under the registered domain, using the public suffix list). Every request, robots.txt redirects included, stays inside the scope. There are deliberately no private-network restrictions, so staging and internal hosts can be crawled.

### ~~F3. Record every redirect hop~~ (done)

**Screaming Frog:** each redirect is its own row with status code and redirect target. There are filters and reports for redirect chains, redirect loops, redirects to non-200 URLs, and temporary vs permanent redirects.

**Why:** Redirects are one of the most common audit findings (migration leftovers, chains that waste crawl budget, internal links to redirected URLs). Today they're invisible.

**How it fits:** Crawlee's HTTP client types support `followRedirect: false`, and the base client honors `redirect: 'manual'`, returning the 3xx response with its status and `Location` header. The approach:

1. Fetch without following redirects.
2. Record a row for the 3xx with `redirectTarget` and `redirectType` (301, 302, 307, 308, meta refresh, and later JS).
3. Enqueue the target (subject to scope rules), carrying a `redirectChainId` in `request.userData` so chains can be rebuilt.

Check whether `CheerioCrawler` exposes the option per request or needs a custom `httpClient`. Meta refresh redirects (`<meta http-equiv="refresh">`) can be detected in the HTML.

**Effort:** M (the HTTP-level change needs investigation; chain reporting is easy once hops are rows).

### ~~F4. Link graph (inlinks and outlinks)~~ (done)

**Screaming Frog:** for every URL, the lower window lists inlinks and outlinks with anchor text, alt text for image links, link type (hyperlink, image, canonical, hreflang, redirect), rel attributes (`nofollow`, `sponsored`, `ugc`), target and link position. There's a bulk "All Inlinks" export.

**Why:** It powers broken-link sources, redirect sources, crawl depth, orphan pages, link scores, anchor text audits and nofollow audits. It's the most important structural gap.

**How it fits:**

- In the request handler, read `a[href]` (and later `img`, `link[rel=canonical]`, `link[rel=alternate][hreflang]`) with Cheerio. Store an edge per link: `{ from, to, anchor, rel, type }`. Crawlee 4's `extractLinks()` returns resolved URLs without enqueueing, but anchors and attributes need direct Cheerio access.
- Keep `enqueueLinks()` for queueing, or switch to `addRequests()` with the URLs already extracted.
- Store edges in a separate collection, not on `PageData`. A 10,000-page site can easily have 500,000 edges, so this pushes toward F25 for big crawls.
- Show inlinks/outlinks in the page detail view (`src/components/page-detail.tsx`), as a scrollable list.

External links should be recorded as edges (and optionally checked with a `HEAD` request) without being crawled. Screaming Frog has an External tab that checks external link status.

**Effort:** M.

### ~~F5. Post-crawl analysis phase~~ (done)

**Screaming Frog:** "Crawl Analysis" runs after the crawl to compute data that needs the whole crawl: link scores, sitemap comparisons, near duplicates, orphan pages, some canonical and hreflang checks.

**Why:** Many checks can't be done one page at a time. Duplicate titles need every title, and an orphan page needs every link.

**How it fits:** Add an `analyzeCrawl(pages, edges, options)` step after `crawler.run()` resolves, before `onCrawlComplete`. Keep the checks as pure functions in a new `src/analysis/` folder so they're easy to unit test. Run it automatically at the end, and on demand for a paused or stopped crawl. Show progress in the status bar.

**Effort:** M (the framework). Individual analyses are counted under their own features.

## 6. Tier 1: Core audit features

These are the checks that make up most of a standard technical SEO audit.

### ~~F6. Issues view with priorities~~ (done, except per-issue overrides → F33)

**Screaming Frog:** the Issues tab lists 300+ issues, warnings and opportunities, each with a type (issue, warning, opportunity), a priority (high, medium, low), the affected URL count, and an explanation of what it means and how to fix it. Version 25 made issues configurable: turn them off or change their type and priority per crawl.

**Why:** It turns a table of data into a to-do list. It's how most people actually use the tool.

**How it fits:**

- Define issues as data: `{ id, category, type, priority, title, description, howToFix, test(page, ctx) }`. Store them in `src/analysis/issues/`.
- Per-page issues run during the crawl, and cross-page issues run in F5.
- Add an Issues view (a new top-level screen, toggled with a key, for example `i`) listing issues with counts. Enter drills down to a filtered page table (needs F16).
- Store per-issue overrides (enabled, type, priority) in the config file (F33).
- Replace the single `indexabilityReason` with a list of reasons; keep the first one as the summary.

**Effort:** M.

### ~~F7. Response code and redirect issues~~ (done)

**Screaming Frog checks:** blocked by robots.txt, blocked resources, no response (timeouts, DNS failures, connection refused), 3xx redirects (with chains and loops), 4xx client errors, 5xx server errors, internal links to redirected URLs, redirects to non-indexable pages.

**Why:** These are the most common high-priority findings.

**How it fits:** With F1, F3 and F4 in place, these are simple filters. "No response" needs failures recorded as rows instead of only as console errors: today `failedRequestHandler` only increments an error counter.

**Effort:** S.

### ~~F8. Broken links with source pages~~ (done)

**Screaming Frog:** select a 4xx URL, then see every page linking to it, with anchor text. The "Client Error (4xx) Inlinks" bulk export is one of the most used exports.

**Why:** A 404 list without sources isn't actionable.

**How it fits:** Join F4's edges against non-2xx pages. Show sources in page detail, and export as `source, target, anchor, status`.

**Effort:** S.

### ~~F9. Page title and meta description checks~~ (done)

**Screaming Frog checks (titles):** missing, duplicate, over 60 characters, below 30 characters, over/below pixel width (Screaming Frog's guidance cites about 561–580 px max and 200 px min), same as H1, multiple title tags, title outside `<head>`.

**Screaming Frog checks (descriptions):** missing, duplicate, over 155 characters, below 70 characters, over pixel width (about 985–1005 px), multiple, outside `<head>`.

**Why:** Classic, high-frequency findings, easy to explain to clients.

**How it fits:**

- Character counts are trivial.
- Pixel width needs a character width table for Google's SERP font (Arial at the relevant size). A static lookup table of per-character widths is accurate enough; there's no need to render text.
- Duplicates need F5: group by normalized text among indexable pages.
- Make thresholds configurable (Screaming Frog exposes them in preferences) and include the units in the issue text.

**Effort:** S.

### ~~F10. Heading checks~~ (done, except the heading outline and skipped-levels check)

**Screaming Frog checks:** H1 missing, duplicate, over 70 characters, multiple H1s, H1 not the first heading. The same set for H2. Columns show the first two of each.

**Why:** Common on-page findings.

**How it fits:** The extractor reads only the first H1 today (`src/crawler/extractor.ts`). Collect all H1s and H2s, with counts. Optional: record the full heading outline (`h1`–`h6` order) and flag skipped levels.

**Effort:** S.

### ~~F11. Canonical checks~~ (done)

**Screaming Frog checks:** missing canonical, self-referencing, canonicalized (points elsewhere), canonical points to non-indexable URL (redirect, 4xx, noindex), multiple conflicting canonicals, relative canonical, canonical outside `<head>`, canonical in HTTP `Link` header, canonical chains, unlinked canonical (only reachable through the canonical).

**Why:** Canonical mistakes silently remove pages from search.

**How it fits:** Extend the extractor to read every `link[rel=canonical]` and the HTTP `Link` header. Add the canonical as a link-graph edge of type `canonical` and enqueue it, so its target is crawled. Cross-page checks run in F5.

**Effort:** S.

### ~~F12. Full directives parsing~~ (done)

**Screaming Frog checks:** the Directives tab covers `index`/`noindex`, `follow`/`nofollow`, `none`, `noarchive`, `nosnippet`, `max-snippet`, `max-image-preview`, `max-video-preview`, `noimageindex`, `notranslate`, `unavailable_after`, `refresh`, from both meta robots and `X-Robots-Tag`, including bot-specific variants (`<meta name="googlebot">`).

**Why:** `nofollow` pages and bot-specific directives are often missed. Today only `noindex` is detected.

**How it fits:** Parse directive lists from `meta[name=robots]`, `meta[name=googlebot]`, `meta[name=bingbot]` and every `X-Robots-Tag` value (which may be prefixed with a bot name). Respect `nofollow` when enqueueing, optionally. Screaming Frog follows `nofollow` links only when configured to.

**Effort:** S.

### ~~F13. Crawl depth and internal link counts~~ (done)

**Screaming Frog:** Crawl Depth column (clicks from the start URL), unique inlinks count, outlinks counts, and Link Score (an internal PageRank-like score, 0–100), computed in Crawl Analysis.

**Why:** Important pages buried 6+ clicks deep, or with one inlink, are a classic architecture finding.

**How it fits:** Crawlee 4 already tracks depth as `request.crawlDepth` (used by `maxCrawlDepth`), so it only needs to be copied into the page record. Note that this is the depth at which the URL was first discovered, which matches "shortest click path" only for breadth-first crawling. Inlink counts and link score come from F4 in F5. A simple iterative PageRank over internal edges is about 30 lines of code.

**Effort:** S.

### ~~F14. URL hygiene checks~~ (done)

**Screaming Frog checks:** uppercase characters, underscores, non-ASCII characters, multiple slashes, repetitive path segments, URLs with parameters, spaces, URLs over 115 characters, internal search URLs, fragment-only links, duplicate URLs differing only by case or trailing slash.

**Why:** Cheap to check and useful for spotting crawl traps and duplicate URL patterns.

**How it fits:** Pure functions over the URL string. Run them per page during the crawl.

**Effort:** S.

### ~~F15. Security checks~~ (done)

**Screaming Frog checks:** HTTP URLs, mixed content (HTTPS page loading HTTP resources), form on HTTP URL, form posting to HTTP, unsafe cross-origin links (`target="_blank"` without `rel="noopener"`), protocol-relative resource links, and missing security headers: HSTS, Content-Security-Policy, X-Content-Type-Options, X-Frame-Options, Referrer-Policy.

**Why:** Cheap checks that matter to both SEO and security teams.

**How it fits:** Header checks read `response.headers`. Mixed content needs resource URLs from `img[src]`, `script[src]`, `link[href]`, `iframe[src]` (also useful for F23).

**Effort:** S.

### ~~F16. Filtering, search and views in the TUI~~ (done, except the Links and Sitemaps views)

**Screaming Frog:** each tab has filters (for example, Page Titles > Duplicate), there's a search box over the current view, and columns can be sorted, hidden and reordered.

**Why:** With more data, the single table becomes unusable without filters. This is the UI work that makes Tier 1 usable.

**How it fits:**

- A filter prompt (`/` to search URL or title text, like `less`).
- Quick filters bound to keys or a menu: status class, indexable/non-indexable, content type, "has issue X".
- Sorting by the selected column (for example, press `S` on a column header).
- Views: Pages (today's table), Issues (F6), Links (F4), Sitemaps (F18), switched with number keys or a tab bar.
- Table rendering stays as it is (`src/components/table.tsx`); filtering happens on the `pages` array before it's passed in.

**Effort:** M.

### ~~F17. Better exports~~ (done, except filename patterns and output folder → F33)

**Screaming Frog:** export any tab or filter as shown, bulk exports (all inlinks, all outlinks, response codes with inlinks, images missing alt text with source pages), and reports (redirect chains, canonical chains, crawl overview). Version 25 added Markdown export and custom export filename patterns.

**Why:** Exports feed client reports and spreadsheets. Today's CSV is missing the canonical column, and there's no way to export a filtered view.

**How it fits:**

- Export what's on screen (current view and filter) with `e`, and keep a "full export" option.
- Add issue, inlinks and redirect chain exports.
- Add the canonical column to CSV (`src/export/csv.ts`).
- Markdown export of the issues summary is useful for pasting into tickets and reports.
- Allow an output directory and filename pattern (config).

**Effort:** S.

## 7. Tier 2: High-value additions

These turn MumblingToad from an ad-hoc crawler into something people can rely on for recurring audits.

### ~~F18. XML sitemap audit~~ (done)

**Screaming Frog:** crawls XML sitemaps (from robots.txt or a URL), and after Crawl Analysis reports URLs in the sitemap but not found by crawling (orphans), indexable URLs not in the sitemap, non-indexable URLs in the sitemap, URLs in multiple sitemaps, and sitemaps over 50,000 URLs or 50 MB. It also generates XML sitemaps from a crawl.

**Why:** Sitemap vs crawl comparison is a core audit step, and the most reliable way to find orphan pages without analytics data.

**How it fits:** Crawlee 4 ships `SitemapRequestLoader` and sitemap parsing utilities, and the crawler already accepts `application/xml`. Discover sitemaps from robots.txt `Sitemap:` lines and `/sitemap.xml`, parse them, mark URLs with `inSitemap`, and enqueue them optionally. Comparisons run in F5. Sitemap generation is an export from indexable 200 pages.

**Effort:** M.

### ~~F19. List mode~~ (done)

**Screaming Frog:** "List" mode crawls only a provided list of URLs (pasted, from a file, or from a sitemap) without following links.

**Why:** Checking a migration redirect map, a list of URLs from a client, or URLs from Search Console is a very common task.

**How it fits:** Accept `--list urls.txt` (or `-` for stdin) and a prompt option. Set `maxCrawlDepth: 0`, or skip `enqueueLinks`, and pass all URLs to `crawler.run()`.

**Effort:** S.

### ~~F20. Headless CLI mode~~ (done)

**Screaming Frog:** full CLI with headless crawling, config files, chosen exports, and scheduling. Version 24 added sending exports by email and showing crawl changes in notifications.

**Why:** Lets MumblingToad run in cron jobs and CI (for example, fail a deploy if new 404s or `noindex` pages appear). A Node CLI tool is well suited to this.

**How it fits:**

- `--headless` (or auto-detect no TTY) skips Ink and prints progress to stderr.
- `--output-dir`, `--export csv,json,issues`, `--config file.json`.
- Exit codes based on issue thresholds, for example `--fail-on high`.
- Scheduling can be left to cron or CI. There's no need to build a scheduler.

**Effort:** M.

### ~~F21. Save, reopen and compare crawls~~ (done)

**Screaming Frog:** crawls are saved (to a database in database storage mode) and can be reopened later. Compare mode diffs two crawls (new, removed and changed URLs, and issues that appeared or were fixed). Version 24 added automatic comparison for scheduled and CLI crawls.

**Why:** Before/after comparisons (migrations, releases) and tracking progress on fixes.

**How it fits:** Needs crawl data persisted (F25). Comparison is a join on URL with per-field diffs and issue set differences. In headless mode, `--compare-with previous` plus the exit codes from F20 gives regression testing.

**Effort:** L (mostly F25).

### ~~F22. Duplicate and thin content~~ (done)

**Screaming Frog:** exact duplicates (hash of page content), near duplicates (similarity at or above a threshold, 90% by default, computed with minhash), low content pages (under 200 words by default), Lorem Ipsum placeholder text, and soft 404 detection.

**Why:** Duplicate content and thin pages are common findings on e-commerce and templated sites.

**How it fits:** Compute an MD5 of normalized body text during the crawl for exact duplicates. For near duplicates, compute a MinHash signature (word shingles) per page and group with LSH in F5; there are small npm packages for both. Allow restricting the compared content to a CSS selector (Screaming Frog lets you exclude nav and footer). Soft 404: 200 status with titles or text like "not found".

**Effort:** M.

### ~~F23. Image checks~~ (done, except background images and rendered-size checks)

**Screaming Frog checks:** missing alt text, missing alt attribute, alt text over 100 characters, images over 100 KB, missing `width`/`height` attributes (layout shift), incorrectly sized images, background images (when rendering).

**Why:** Alt text and image weight are common accessibility and performance findings.

**How it fits:** Collect `img` elements (src, alt, width, height) per page as F4 edges of type `image`. Size checks need image responses: a `HEAD` request (or `GET` with a range) to read `Content-Length`. Crawlee rejects image content types today, so use `sendRequest` or a separate lightweight queue for resources.

**Effort:** M.

### ~~F24. Custom search and extraction~~ (done, except XPath)

**Screaming Frog:** Custom Search finds pages that contain (or don't contain) text or regex in the HTML. Custom Extraction pulls values out of pages with CSS selectors, XPath or regex into custom columns (for example, prices, author names, analytics IDs, schema types).

**Why:** One of Screaming Frog's most powerful features. It makes the tool useful for audits nobody anticipated: "which pages are missing the GTM snippet?", "list every product SKU".

**How it fits:** Cheerio makes CSS extraction trivial; regex is trivial too. XPath needs an extra library and can wait. Define extractors in config: `{ name, type: 'css' | 'regex', selector, attribute?, mode: 'text' | 'html' | 'attr' | 'count' }`. Results become dynamic columns: extend `COLUMN_DEFINITIONS` at runtime and store values in a `custom` map on `PageData`.

**Effort:** M.

### ~~F25. Disk-backed crawl storage~~ (done)

**Screaming Frog:** memory or database storage. Database mode supports crawls of millions of URLs and saves crawls automatically.

**Why:** Needed for large sites, for F21 (saved crawls and comparison), and for the edge volume from F4.

**How it fits:** Use SQLite (`better-sqlite3` or Node's built-in `node:sqlite`, which is available in Node 26) with tables for pages, edges, issues and crawl metadata. The UI reads windows of rows instead of the whole array. Crawlee's own queue can stay in memory, or use `FileSystemStorageBackend` for resumable crawls.

**Effort:** L.

**Status:** pages, URLs and the request queue are in SQLite (`node:sqlite`) as crawl sessions, with a custom crawlee request manager over the `queue` table so crawls resume. Edges and issues come with F4 and F6.

### ~~F26. Hreflang checks~~ (done, except hreflang in XML sitemaps)

**Screaming Frog checks:** non-200 hreflang URLs, missing return links, inconsistent language and region return links, non-canonical return links, noindex return links, incorrect language or region codes, multiple entries for one language, missing self-reference, missing `x-default`. Hreflang can come from HTML, HTTP headers or the XML sitemap.

**Why:** Essential for international sites, where errors are common and hard to spot by hand.

**How it fits:** Extract `link[rel=alternate][hreflang]` (and the HTTP `Link` header) as edges of type `hreflang`. Validate codes against ISO 639-1 and ISO 3166-1 lists. Reciprocity checks run in F5.

**Effort:** M.

### ~~F27. Structured data extraction~~ (done; validation left to Google's Rich Results Test, RDFa out of scope)

**Screaming Frog:** extracts JSON-LD, Microdata and RDFa, validates against Schema.org and Google rich result requirements, and reports parse errors, validation errors and warnings.

**Why:** Rich results drive click-through rates, and broken structured data is common after template changes.

**How it fits:** Phase 1 (S): extract JSON-LD blocks, report parse errors, and list `@type` values per page. Phase 2 (L): validate against Schema.org and Google's rich result requirements. That's a large, moving target and might be better as a link-out to Google's Rich Results Test.

**Effort:** M overall (S for phase 1).

### ~~F28. Social meta tags~~ (done, except og:image size checks)

**Screaming Frog:** the Social tab (v25) covers Open Graph and X (Twitter) Card tags, flagging missing tags, broken images and incorrectly sized images.

**Why:** Controls how pages look when shared. Cheap to add.

**How it fits:** Extract `og:*` and `twitter:*` meta tags. Report missing `og:title`, `og:description`, `og:image`, `og:url` and `twitter:card`. Image checks reuse F23.

**Effort:** S.

### ~~F29. Uncrawlable links~~ (done)

**Screaming Frog:** Version 24 added detection of common uncrawlable link types, shown in the Links tab with a "Pages With Uncrawlable Internal Outlinks" filter.

**Why:** Links that search engines can't follow (`href="javascript:..."`, `<a>` without `href`, `onclick` navigation, `<span>` links) cause orphan pages and are hard to find manually.

**How it fits:** While extracting links (F4), record `a` elements without a valid `href`, `javascript:` URLs, and elements with `onclick` handlers containing `location` assignments.

**Effort:** S.

### ~~F30. Auto throttle~~ (done)

**Screaming Frog:** Version 25 added automatic throttling: the crawl slows down when the server returns 429 or 503, or connections fail, and speeds back up when it recovers.

**Why:** Avoids getting blocked, keeps crawls of fragile sites safe, and saves manual speed tuning.

**How it fits:** Crawlee 4's `ConcurrencySystem` already scales down under load, and the crawler records "pacing signals". Check whether 429 handling plus `Retry-After` is built in. If not, track 429/503 rates in the engine and lower `maxConcurrency` or raise the delay dynamically. Show the current rate in the sidebar.

**Effort:** S.

### ~~F31. Page size and response time issues~~ (done)

**Screaming Frog:** response time and size columns, with issues for slow responses and large HTML pages.

**Why:** Cheap performance hints without a browser.

**Done:** the HTTP client measures time to first byte and uncompressed HTML size for each page, and response time now stops when the download ends instead of after parsing. Two warnings in a Performance category: time to first byte over 1 second, and HTML over 2 MB (Googlebot's limit). Both values are in the page detail and exports, and HTML size is a sortable column. Rendering doesn't change them.

**Effort:** S.

### F33. JSON configuration file (part 1 done: personal settings and config files; issue settings and export settings left)

**Screaming Frog:** saves and loads configuration profiles. Version 25 added JSON config, which AI assistants can edit.

**Why:** Needed for repeatable crawls, headless mode, issue overrides and custom extractors.

**How it fits:** Built: personal defaults in the platform's settings folder, and config files loaded with `--config` in the interface and headless. Options saves both. Settings come from one source at a time: a config file replaces the personal defaults. Validation is hand-written, in `src/config/`. Left: issue types, priorities and thresholds (part 2), and the export folder and filename pattern (part 3).

**Effort:** S.

## 8. Tier 3: Later, or heavier lifts

### ~~F34. JavaScript rendering~~ (done)

**Screaming Frog:** renders pages in headless Chromium, with a JavaScript tab that compares raw and rendered HTML (titles, links, canonicals changed by JavaScript) and reports JavaScript errors.

**Done:** fetch-then-render. The `CheerioCrawler` still fetches every URL (redirects, status codes, retries, robots.txt and scope unchanged); with *JavaScript rendering* on, each HTML response is then opened in headless Chromium through Playwright, with the fetched document served as the page so the server isn't hit twice, and the fields and links are extracted from the rendered DOM. Script and meta-refresh navigations are recorded as client-side redirects, not followed by the browser. The Options screen's Browser section sets rendering, asset blocking, the network-idle wait, window size and screenshots (viewport or full page, saved next to the database, opened from the page detail with `v`). A page that fails to render is a `render-error` row built from the raw HTML. Raw-versus-rendered comparison and JavaScript error reporting aren't built.

### F35. Google Search Console, GA4 and PageSpeed Insights

**Screaming Frog:** API integrations pull clicks, impressions and positions (Search Console), sessions (GA4), Core Web Vitals and Lighthouse scores (PageSpeed Insights), and URL Inspection results, as columns. They also find orphan pages that get traffic but have no internal links.

**Why:** Connects technical issues to traffic, which helps prioritize them.

**How it fits:** PageSpeed Insights is the easiest: it needs only an API key, but is rate limited, so run it as a post-crawl enrichment for selected pages. Search Console and GA4 need OAuth, which is awkward in a terminal (device code flow works). All are best as post-crawl enrichment stored with the crawl (F25).

**Effort:** L.

### F36. Accessibility checks

**Screaming Frog:** an Accessibility tab driven by the axe-core engine (WCAG 2.x checks).

**Why:** Overlaps with SEO and is increasingly requested, but it needs a rendered DOM.

**How it fits:** Run `axe-core` inside `PlaywrightCrawler` pages (F34). A small subset (missing `lang`, missing alt, empty links and buttons, missing form labels) can be checked with Cheerio in the meantime.

**Effort:** L (S for the static subset).

### F37. Authentication, custom headers and cookies

**Screaming Frog:** basic, digest and form-based authentication, custom HTTP headers, cookie storage, proxy configuration.

**Why:** Needed for staging sites, which is where pre-launch audits happen.

**How it fits:** Basic auth and custom headers go in a pre-navigation hook. Cookies through Crawlee's session pool. Form login needs a browser or a scripted login request. Keep credentials out of exported files and logs.

**Effort:** M.

### F38. Link position classification

**Screaming Frog:** classifies each link by position (navigation, header, sidebar, content, footer) using configurable rules over the link's DOM path.

**Why:** "This page only gets links from the footer" is a useful internal-linking insight.

**How it fits:** While extracting links (F4), walk up from the `a` element to find the nearest `nav`, `header`, `footer`, `aside` or `main`, with configurable selector overrides.

**Effort:** M.

### F39. Site structure view

**Screaming Frog:** crawl tree and directory tree visualizations (force-directed graphs and tree graphs) and a "Site Structure" panel with depth counts.

**Why:** Helps explain architecture problems to stakeholders.

**How it fits:** Graph visualizations don't suit a terminal. A collapsible directory tree with page counts and issue counts per folder fits well (like `ncdu`). A depth histogram can go in the sidebar. For graphs, export to a format other tools can render (GraphML, or a self-contained HTML file).

**Effort:** M.

### F40. Spelling and grammar

**Screaming Frog:** checks page text for spelling and grammar errors in many languages.

**Why:** Useful for content teams, but noisy (brand names, jargon).

**How it fits:** Spelling with a Hunspell dictionary package and a site-specific ignore list. Grammar would need LanguageTool or similar.

**Effort:** M.

### F41. AI features: embeddings, semantic similarity, prompts

**Screaming Frog:** Version 22 added embeddings with semantic similarity analysis (similar pages above a configurable threshold, 0.95 by default) and a 2D content cluster diagram. It integrates with AI providers to run prompts against page content (for example, generating alt text or meta descriptions) and can find low-relevance content.

**Why:** Helps find cannibalization, related pages for internal linking, and redirect targets in migrations.

**How it fits:** Optional and provider-agnostic: send extracted main content to an embeddings API, store the vectors (F25), and compute cosine similarity in F5. Generated metadata suggestions are a natural export column. Costs money per page, so it should be opt-in with a page limit.

**Effort:** L.

### F42. MCP server

**Screaming Frog:** Version 24 added an MCP server, so AI assistants can run crawls, query results and export data. Version 25 added JSON config and MCP debugging tools.

**Why:** Lets users ask an assistant "what are the biggest issues on this site?" against real crawl data. MumblingToad is a Node app, so the official TypeScript MCP SDK fits naturally.

**How it fits:** Build on headless mode (F20) and stored crawls (F25): tools such as `start_crawl`, `get_crawl_status`, `list_issues`, `get_pages(filter)`, `get_inlinks(url)`, `export`.

**Effort:** M.

### F43. Segments

**Screaming Frog:** segments group URLs by rules (for example, URL contains `/blog/`, or a custom extraction value), and filters and reports can be broken down by segment.

**Why:** Makes large-site audits readable ("40% of product pages are missing a description").

**How it fits:** Segment rules in config. Store a segment field per page and add per-segment counts to the Issues view.

**Effort:** M.

## 9. Not recommended

| Feature | Reason |
| --- | --- |
| AMP checks | AMP is deprecated in most SEO workflows; Google no longer requires it for Top Stories. |
| A full graphical visualization suite | Doesn't fit a terminal app; exporting graph data (F39) covers the need. |
| A built-in scheduler | Cron, systemd timers and CI already do this well; headless mode (F20) is enough. |
| Desktop-style emailing of reports | Better handled by the CI or cron job that runs headless mode. |
| Full Google rich result validation | A large, frequently changing rule set; link out to Google's Rich Results Test instead (see F27). |
| RDFa extraction | Out of scope; F27 covers JSON-LD and Microdata. |
| Pagination checks (`rel="next"`/`rel="prev"`, formerly F32) | Legacy; Google no longer uses these tags for indexing. |

## 10. Suggested roadmap

Each phase is usable on its own.

**Phase 1: Make what exists correct (Tier 0, about 1–2 weeks)**
~~F1 options~~, ~~F2 include/exclude~~, ~~F2a crawl scope~~, F33 config file, ~~F3 redirect hops~~, ~~F31 timing fix~~. (The canonical CSV column and the Options-restart fix are done.)

**Phase 2: Link graph and issues (about 2–3 weeks)**
~~F4 link graph~~, ~~F5 analysis phase~~, F6 issues view, F16 filters and views, then the cheap checks: F7, F8, F9, F10, F11, F12, F13, F14, F15, F17.
_Result: a credible technical audit tool._

**Phase 3: Workflows (about 3–4 weeks)**
~~F19 list mode~~, ~~F20 headless CLI~~, ~~F18 sitemaps~~, ~~F24 custom extraction~~, ~~F28 social tags~~, ~~F29 uncrawlable links~~, ~~F30 auto throttle~~, ~~F22 duplicates~~, ~~F23 images~~.

**Phase 4: Scale and history**
~~F25 disk storage~~, ~~F21 saved crawls and comparison~~, ~~F26 hreflang~~, ~~F27 structured data~~, F42 MCP server.

**Phase 5: Heavy features, by demand**
~~F34 JS rendering~~ (then F36 accessibility), F35 Google integrations, F37 authentication, F38–F41, F43.

## 11. Architecture changes these features need

### Data model

`PageData` (`src/crawler/types.ts`) is one flat record per URL. The features above need:

- **Pages** with more fields (all headings, directives, hashes, sizes, depth, flags such as `inSitemap`, custom extraction values), and a list of indexability reasons instead of one.
- **Edges** as a separate collection: `{ from, to, type, anchor, alt, rel, position }`.
- **Issues** as a separate collection: `{ issueId, url, details }`, with definitions kept as data.
- **Crawl metadata**: start URL, options used, start and end times, Crawlee version. Needed for saved crawls and comparison.

### Engine structure

`src/crawler/engine.ts` mixes crawling, extraction and stats. As the feature count grows:

- **Extractors** become small modules that each read the Cheerio object and response and return fields (titles, headings, directives, links, images, social, structured data, custom).
- **Checks** become per-page and cross-page issue definitions under `src/analysis/`.
- **The engine** only orchestrates: fetch, run extractors, store, enqueue.

This keeps each piece unit-testable. Today the engine itself has no tests.

### Memory and scale

Per-page data is small, but edges grow much faster than pages (typically tens to hundreds of links per page). Plan for F25 (SQLite) before link graph data is enabled for very large crawls. In the meantime, cap stored edges per page, or store anchors only for internal links.

### UI

The single-screen layout needs a view system (Pages, Issues, Links, Sitemaps, Structure) and a filter model shared across views. Ink handles this well. Keep key bindings consistent with what exists: lowercase single keys for actions, `/` for search, number keys or Tab-like cycling for views.

## 12. Sources

Screaming Frog's website blocks automated fetching, so feature details were confirmed through search summaries of its documentation, issue pages and release notes, supplemented by well-established knowledge of the tool. Check details against the live documentation before building to a specific behavior.

- SEO Spider issues reference: https://www.screamingfrog.co.uk/seo-spider/issues/
- SEO Spider tabs (user guide): https://www.screamingfrog.co.uk/seo-spider/user-guide/tabs/
- SEO Spider configuration (user guide): https://www.screamingfrog.co.uk/seo-spider/user-guide/configuration/
- Release history: https://www.screamingfrog.co.uk/seo-spider/release-history/
- Version 24.0 (MCP, auto compare, uncrawlable links): https://www.screamingfrog.co.uk/blog/seo-spider-24/
- Version 25.0 (JSON config, configurable issues, auto throttle, social tab): https://www.screamingfrog.co.uk/blog/seo-spider-25/
- Version 22.0 (embeddings and semantic similarity): https://www.screamingfrog.co.uk/seo-spider-22/
- Semantic similarity: https://www.screamingfrog.co.uk/seo-spider/semantic-similarity/
- Page title thresholds: https://www.screamingfrog.co.uk/seo-spider/issues/page-titles/over-60-characters/ and https://www.screamingfrog.co.uk/seo-spider/issues/page-titles/over-561-pixels/
- Meta description thresholds: https://www.screamingfrog.co.uk/seo-spider/issues/meta-description/over-155-characters/
- Crawlee 4 API (installed `@crawlee/*` 4.0 type definitions and the bundled v4 upgrade guide): `maxCrawlDepth`, `respectRobotsTxtFile`, `onSkippedRequest`, `extractLinks`, `followRedirect`
