# XML sitemap audit (design)

Roadmap item F18.

## Intent

Comparing a site's XML sitemaps with what the crawl finds is a core audit step, and the most reliable way to
find orphan pages without analytics data. MumblingToad reads the sitemaps, crawls their URLs, and reports
the mismatches as issues.

## Goals

- Discover sitemaps at the start of a crawl: the `Sitemap:` lines of the start host's robots.txt, else
  `/sitemap.xml`. Follow sitemap index files. `.xml.gz` sitemaps are read.
- Record each sitemap (status, URL count, size, error, parent index) and which sitemap lists which URL.
- **Crawl sitemap URLs** (option, on): in-scope sitemap URLs are queued like links and count toward Max
  Pages. **Read XML sitemaps** (option, on) turns the feature off entirely.
- Issues (analysis scope, new Sitemaps category):
  - in a sitemap, not linked from any crawled page (orphan)
  - indexable 200 HTML page in no sitemap (only when some sitemap was read)
  - non-indexable page in a sitemap
  - 3xx, 4xx, 5xx or no-response URL in a sitemap
  - URL in more than one sitemap
  - sitemap over 50,000 URLs or 50 MB (a site-level issue, reported on the start page)
- Pages table: an `In sitemap` column (sortable, off by default). Page detail: the sitemaps that list the
  page.
- Exports: **Sitemaps CSV** (one row per sitemap) and **XML sitemap** (generated from indexable 200 HTML
  pages; split into files of 50,000 URLs with an index when larger).

## Non-goals

- Image, video, news and hreflang sitemap extensions; `lastmod`, `changefreq` and `priority` checks.
- A Sitemaps tab (the CSV covers it for now).
- Sitemaps given by URL on the prompt (list mode, F19, will take a sitemap URL).

## Constraints

- Nothing outside the crawl scope is requested: sitemap fetches and their redirects (followed hop by hop,
  at most 5) stay in scope, like robots.txt. Sitemap entries outside the scope are recorded, not queued.
- Sitemaps are untrusted input: at most 1,000 sitemap files and 1,000,000 recorded sitemap URLs per crawl, a
  sitemap is read up to 50 MB (decompressed); past that it is flagged and the rest ignored.
- Link-derived crawl depth must stay meaningful: sitemap URLs are queued behind the link frontier (a URL a
  link reaches first gets its link depth), and a queued sitemap URL that a link later reaches moves up with
  the link's depth. URLs only the sitemaps list are crawled last, at depth 1, and respect Max Depth.
- The crawl does not finish while sitemaps are still being read.

## Approaches

1. **crawlee's `Sitemap.load` / `SitemapRequestLoader`.** Rejected: they fetch with their own client, outside
   our scope checks, and give no per-sitemap status, size or error.
2. **Through the crawl queue** (sitemaps as requests). Rejected: our HTTP client empties non-HTML bodies by
   design, and sitemap rows would mix with pages.
3. **Chosen: a discovery task beside the crawl.** It fetches sitemaps itself through the scope-checked,
   size-capped path (like robots.txt), parses each document with crawlee's `parseSitemap` on the raw text
   (nested sitemaps emitted, not fetched by crawlee), writes rows through the write buffer, and adds URLs to
   the request manager.

## How

- Migration 6: `sitemaps (session_id, url_id, status_code, fetch_status, error_message, url_count, size_bytes,
  is_index, parent_url_id, over_limit, fetched_at)`, `sitemap_urls (session_id, url_id, sitemap_url_id)`
  (WITHOUT ROWID, keyed for "in how many sitemaps"), `sessions.sitemaps_read_at` (discovery is not repeated on
  resume once it completed; a restart clears it).
- The request manager gains deferred requests (order keys after every normal one) with promotion on a
  normal add, and a "producer open" hold for `checkReadiness`.
- `PageData.inSitemap` (count of sitemaps listing the page) from the page query.

## Left to the builder

Issue wording and priorities, CSV columns, the page detail layout of the sitemap list.
