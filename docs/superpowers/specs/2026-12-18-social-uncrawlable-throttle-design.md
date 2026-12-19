# Social tags, uncrawlable links and auto throttle (design)

Roadmap items F28, F29 and F30: the three small tier 2 items, in one branch (`feat/tier2-social-links-throttle`,
stacked on `feat/tier2-list-headless`). The user asked to go ahead without approvals.

## Intent

- **F28:** show how pages look when shared: flag missing Open Graph and X (Twitter) Card tags.
- **F29:** find links search engines can't follow, which hide pages from them and are hard to spot by hand.
- **F30:** keep crawls of fragile or rate-limited sites safe without manual speed tuning: slow down when the
  server pushes back, speed back up when it recovers.

## Goals

### F28 Social meta tags
- An extractor reads `meta[property|name]` for `og:title`, `og:description`, `og:image`, `og:url`, `og:type`,
  `twitter:card`, `twitter:title`, `twitter:description`, `twitter:image` (first of each, trimmed, at most
  500 characters). `og:image` and `og:url` resolve against the document base. Stored as `social_json`
  (migration 10), null for non-HTML rows and sessions from before.
- New issue category **Social** (`social`), page scope, on HTML 2xx indexable pages:
  - `social-og-title-missing`, `social-og-description-missing`, `social-og-image-missing` (opportunity, medium)
  - `social-og-url-missing`, `social-twitter-card-missing` (opportunity, low)
  - `social-og-url-mismatch` (warning, low): `og:url` differs from the page's canonical, or from its URL when
    it has no canonical. Detail: the `og:url`.
  - `social-twitter-card-invalid` (warning, low): `twitter:card` is not `summary`, `summary_large_image`,
    `app` or `player`. Detail: the value.
- The page detail lists the tags under **Social**.

### F29 Uncrawlable links
- While extracting, count link-like elements a crawler can't follow:
  - `<a>` without `href`, unless it is only a named anchor (`name` or `id`, no `onclick`, no `role`);
  - `<a href="javascript:…">`;
  - any other element with an `onclick` that navigates (`location`, `window.open`, `navigate(`).
- Stored as `uncrawlable_json` (migration 10): `{ count, samples }`, at most 5 samples, each the element's
  outer HTML cut to 200 characters.
- Issue `links-uncrawlable` (links, warning, medium, page scope, HTML 2xx): detail `N uncrawlable links`. The
  page detail lists the samples.

### F30 Auto throttle
- New option **Auto throttle** (`autoThrottle`, default on) in Options → Crawl and `--config`.
- Strain signals: a 429 or 503 response, and a request that fails without a response (connection errors,
  timeouts). Everything else that got a response is a success.
- On strain (at most once per 2 s, so one burst from parallel requests counts once): concurrency halves (at
  least 1) and the added delay doubles (at least 500 ms, at most 10 s).
- Recovery: after 20 successes in a row and at least 10 s since the last change, one step back: concurrency
  +1 (up to the configured limit) and the delay halves (under 250 ms it drops to none). Throttling ends when
  both are back at the configured values.
- The added delay is on top of Request Delay. Concurrency changes the running pool's limit.
- Each change logs one line (`Server is struggling (429): slowing to 2 workers, 1.0 s delay` / `Back to full
  speed`). The sidebar shows `Throttled: 2 workers · 1.0 s delay` while throttled, and the headless progress
  line ends with `· throttled`. The stats carry `throttle: { concurrency, delayMs } | null`.
- Off: today's behaviour (429 Retry-After waits per request remain either way).

## Non-goals
- Broken or badly sized `og:image` checks (needs og:image fetched as an image; later, with F23's queue).
- Uncrawlable links in rendered DOM beyond what the parsed HTML has; `<span>`-only links without `onclick`.
- Persisting the throttle state across pause/resume (a resume starts at full speed).

## Approaches
- Store tags and uncrawlable samples as JSON columns (picked): matches `security_json` / `mixed_content_json`;
  one column per tag would add nine columns nobody queries.
- Throttle by changing crawlee's autoscaled pool `maxConcurrency` plus a pre-navigation delay (picked), versus
  crawlee's `sameDomainDelaySecs` (the engine forbids it: it fights the handler's own 429 retries) or a
  throttling request manager (same problem).
