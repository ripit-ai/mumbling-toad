# JavaScript rendering

Full design (project). Draft 2026-12-16, revised after the builder check.

## Intent

One of the sites the user manages builds its pages with JavaScript. The HTTP crawler sees an empty shell: no
title, no headings and no links, so the crawl stops at the start page. The user needs an option that renders
each page in a headless browser and audits what the browser shows.

The current HTTP crawler stays the default. Both modes are kept and maintained.

## Goals, non-goals, anti-goals

- **Goal:** a "JavaScript rendering" setting in Options. When it is on, every HTML page is rendered in headless
  Chromium before its data is extracted. Titles, headings, word count, directives, canonical and links all come
  from the rendered page.
- **Goal:** everything the HTTP crawler gets right today works the same in rendering mode: one row per redirect
  hop, status codes, 429/5xx retries, robots.txt, crawl scope, include/exclude patterns, depth, max pages,
  pause/resume and sessions.
- **Goal:** a JavaScript redirect (the page script sends the browser to another URL) is recorded like a meta
  refresh, as its own redirect type, and followed under the same scope rules.
- **Non-goal:** comparing raw and rendered HTML ("content only in rendered HTML" issues). Approach A keeps both,
  so this can come later.
- **Non-goal:** screenshots, a visible browser window, browsers other than Chromium, per-page render settings.
- **Non-goal:** sharing cookies between the HTTP fetch and the browser.
- **Anti-goal:** a second crawl engine. The browser is a step inside the existing request handler, not a
  separate crawler with its own redirect, retry and scope handling.
- **Anti-goal (user, 2026-12-16):** scope does not apply to the browser's asset requests. Only URLs the crawl
  queues and fetches must be in scope. Scripts, styles, XHR/fetch calls and other assets the page loads may go
  to any host. No private-network guards (see the crawl scope design).

## Constraints

- Node 26, crawlee 4 (`CheerioCrawler` with `ManualRedirectHttpClient`), Ink 6, vitest, pnpm.
- Chromium is a 150–300 MB download. It is installed with Playwright's own installer, never silently at crawl
  time.
- A rendered page costs roughly 100–300 MB of memory and several times the time of an HTTP fetch. Concurrency is
  still the user's Concurrency Limit.

## Approaches

**A. Fetch first, then render (chosen by the user).** Every URL is fetched exactly as today. For a response that
reaches the handler's `html` branch, the browser opens the URL with the main document served from the body
already fetched, runs the page's JavaScript, and the extractors read the rendered DOM. Redirects, status, retries,
robots.txt and scope are unchanged. This is how Screaming Frog renders.

**B. Crawlee's `PlaywrightCrawler`.** The browser fetches pages itself and follows redirects on its own. Keeping
one row per hop and in-scope redirects means intercepting every navigation and rebuilding redirect, retry and
status handling for a second engine. Rejected: it duplicates the engine (the anti-goal) for no gain.

## Decisions

### The option

- `CrawlOptions.renderJs: boolean`, default `false` in `DEFAULT_CRAWL_OPTIONS`. Saved sessions without it read
  as `false` through the existing defaults merge.
- Options screen field "JavaScript rendering", values "Off" / "On (headless Chromium)". ←/→ and Enter toggle it,
  like Crawl scope.
- Locked once a crawl starts: not editable on resume or restart (not in `RUNTIME_FIELDS`). *(User, 2026-12-16:
  a crawl's settings are fixed when it starts.)*

### The flow (approach A)

1. Fetch as today through `ManualRedirectHttpClient`. `decideResponse` is unchanged. Redirect, retry, error and
   non-HTML responses are handled exactly as now and are never rendered.
2. In the `html` branch, when `renderJs` is on, call the renderer with the URL, the response status, the response
   headers and the body (the HTML crawlee already decoded, from `context.body`). Every response that reaches
   the `html` branch is rendered, 4xx and 5xx HTML pages included. *(My call: rendered and raw data then
   differ only by mode, not by status.)*
3. The extractors and `extractLinks` run on `cheerio.load(rendered.html)`. The `Response` passed to extractors is
   still the HTTP response, so `X-Robots-Tag` and content type come from the real headers.
4. Status code, response time and content type on the row come from the HTTP fetch. *(My call: response time
   stays the server's time, which is comparable between modes. Render time is not stored.)*

### The renderer (`src/crawler/renderer.ts`)

- Uses the `playwright` package directly (a new regular dependency), not crawlee's browser pool.
- One Chromium per crawl, launched headless when the crawl starts and closed when it stops, pauses for good,
  finishes or aborts. One browser context with `ignoreHTTPSErrors: true` (as the HTTP crawler ignores TLS errors)
  and the crawl's User-Agent.
- One new page per render, closed afterwards. The number of pages open at once is bounded by the crawler's
  concurrency, because each render runs inside a request handler.
- Request interception (`page.route('**/*')`):
  - The first main-frame navigation, to the URL being rendered, is fulfilled with the fetched status, headers
    and body. The network is not hit a second time for the document.
    - The body is the decoded HTML, sent as UTF-8 with `content-type: text/html; charset=utf-8`.
    - `content-encoding`, `content-length`, `transfer-encoding` and `set-cookie` are dropped. Other headers pass
      through. *(My call: crawlee has already decoded the body, so this keeps non-UTF-8 pages correct. Dropping
      `set-cookie` keeps the cookie non-goal.)*
  - Any later main-frame navigation (a script setting `location`, a form submit, a meta refresh the browser
    acts on) is aborted, and its URL is kept as the page's client-side redirect target. The first one wins.
    A navigation to the same URL, or one that changes only the `#fragment`, is ignored (a reload, not a
    redirect).
  - Image, media and font requests are aborted. *(My call: they don't change the DOM and are most of the bytes.
    Easy to reverse.)*
  - Every other request (scripts, styles, XHR/fetch, frames) goes to the network unchanged, to any host.
- Waiting: wait for `load`, then for the network to be idle for 500 ms, at most `RENDER_WAIT_MS` (5 000 ms) after
  `load`. Then read `page.content()`. *(My call, matching Screaming Frog's 5 s AJAX timeout. Not configurable
  for now.)*
- Total render time is capped by the crawl's navigation timeout (30 s). The request handler timeout grows by the
  same amount when rendering is on.
- Result: `{ html: string; clientRedirect: string | null } | { error: string }`.

### Client-side redirects

- New `RedirectType` value `'javascript'`.
- One rule picks the row's redirect *(my call)*:
  - If the rendered DOM has a meta refresh, it wins: type `'meta-refresh'`, target from the extractor. This
    covers a meta refresh whose delay is longer than the 5 s wait, which the browser never acts on.
  - Otherwise, if the browser tried to navigate away, that target is used, with type `'javascript'`.
- The row keeps its extracted fields (as a meta refresh row does today), gets one redirect edge, and the target
  is followed under the same rules as a meta refresh (`admitRedirect`: in scope and passing the patterns, start
  chain exceptions unchanged).
- The edge type for a JavaScript redirect is `'javascript-redirect'`. Link types are stored as text, so this
  needs no schema change.

### Failures

All *(my calls)*. The aim: a page that failed to render must never look like a page that rendered empty.

- **Render error or timeout on a page:** the handler throws, so crawlee retries the request (the crawl's
  existing `maxRequestRetries`, re-fetching it as for a 5xx). After the last attempt the row is recorded:
  - with a new fetch status `'render-error'`, counted with the errors in the stats and the status bar;
  - with fields and links extracted from the raw HTML (the HTTP crawler's result), and raw links queued as
    usual;
  - with `errorMessage` `render failed: <reason>`, and a warning in the console panel;
  - not indexable, with a new indexability reason "render failed".
  A restart re-crawls such rows. Resume does not (as for every other recorded row).
- **Chromium missing or fails to launch:** the crawl does not start. The session is left `stopped` (resumable),
  and the error names the fix: `Chromium is not installed: run "pnpm exec playwright install chromium"`.
- **Browser crashes mid-crawl:** every render in flight fails as a crash, not as a page error. Each of those
  requests is put back on the queue without using a retry (as a pause does) and no row is written. The
  renderer relaunches Chromium once. A second crash in the same crawl stops the crawl with the error, leaving
  the session resumable.

### Pause, stop and resume

- Pause stops new renders the same way it stops new fetches. In-flight renders finish.
- Stop and abort close the browser. A render cut short by the close is not recorded, and its request goes back
  to the queue like any other request in flight.
- Resume and restart launch a new browser when the session has `renderJs` on.

### Robots.txt and scope

- Unchanged for crawled URLs. The browser's asset requests do not check robots.txt or scope.

### TUI and docs

- Options field as above. The read-only Options view shows it.
- When rendering is on, the Options screen shows a note under Concurrency Limit: "Each browser page uses about
  100–300 MB of memory." Concurrency is not clamped. *(My call: the default is 5, which is about 0.5–1.5 GB.)*
- README: setup (`pnpm exec playwright install chromium`), the option row, a "JavaScript rendering" section
  (what is rendered, what is blocked, the 5 s wait, client-side redirects, memory and speed), and the new
  redirect type in the CSV notes.
- The roadmap's F34 is marked done.

### Packaging

- `playwright` is a regular dependency and stays external to the tsup bundle (tsup leaves dependencies
  external by default). The app is run from a clone (see the README's install steps), so
  `pnpm exec playwright install chromium` works from the repo. *(My call.)*

## Testing

- The renderer and the engine's rendering mode are tested against fixture sites with a real headless Chromium:
  a page that writes its title, headings and links with JavaScript; a script redirect; a meta refresh; a script
  that loads an asset from an unmapped host (allowed); a page that never goes idle (capped wait); a render
  failure (retried, then a `render-error` row from the raw HTML); a browser crash (requeued, no row).
- These tests need Chromium installed. When it is missing they fail with the install command, not skip: a
  skipped test would hide a broken mode. *(My call.)*
- Existing HTTP-mode tests stay unchanged and must still pass.

## Left to the builder

- Exact module boundaries inside the engine (a render step in the `html` branch is expected).
- How the renderer is injected for tests (a tuning seam like `innerHttpClient`).
- How to detect "Chromium missing" from Playwright's launch error.
