# JavaScript rendering

Full design (project). Draft 2026-12-16, revised after the builder check and the user's browser-settings review.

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
- **Goal (user):** browser settings in their own section of a reorganised Options screen, with sections listed
  in a left sidebar: rendering on/off, asset blocking, the render wait, screenshots, and the window size.
- **Goal (user):** optional screenshots of each rendered page, of the window or the full page.
- **Non-goal:** comparing raw and rendered HTML ("content only in rendered HTML" issues). Approach A keeps both,
  so this can come later.
- **Non-goal:** a visible browser window, browsers other than Chromium, per-page render settings, device
  emulation beyond window size and mobile mode (no device pixel ratio or per-device User-Agent).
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

### The options

New and changed `CrawlOptions` keys, with their defaults in `DEFAULT_CRAWL_OPTIONS`. Saved sessions without them
read the defaults through the existing defaults merge. All are locked once a crawl starts: not editable on
resume or restart (not in `RUNTIME_FIELDS`). *(User, 2026-12-16: a crawl's settings are fixed when it starts.)*

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `renderJs` | boolean | `false` | Render HTML pages in headless Chromium. Already exists as a disabled placeholder. |
| `blockAssets` | boolean | `false` | Abort image, media and font requests in the browser. *(User: default off, so everything loads.)* |
| `renderWaitMs` | number | `5000` | After `load`, wait up to this long for the network to be idle. `0` reads the page at `load`. |
| `screenshots` | `'off' \| 'viewport' \| 'full-page'` | `'off'` | Save a PNG of each rendered page. *(User: yes/no plus window/full page; one three-value field.)* |
| `viewport` | `{ preset: ViewportPreset; width: number; height: number }` | Medium desktop | Browser window size. |

Viewport presets *(sizes are my call; the user named the preset list)*:

| `ViewportPreset` | Label | Size | Mobile mode |
| --- | --- | --- | --- |
| `large-desktop` | Large desktop | 1920×1080 | no |
| `medium-desktop` | Medium desktop (default) | 1366×768 | no |
| `small-desktop` | Small desktop / tablet | 1024×768 | no |
| `large-mobile` | Large mobile | 414×896 | yes |
| `small-mobile` | Small mobile | 360×640 | yes |
| `custom` | Custom | user-entered, each side 200–4000 px | no |

"Mobile mode" sets Playwright's `isMobile` and `hasTouch` on the browser context. Device scale factor stays 1
for every preset. The User-Agent is always the crawl's User-Agent option. *(My calls.)*

### The Options screen

The Options screen is reorganised into sections listed in a left sidebar *(user)*. The sections and what they
hold *(the split of today's fields is my call; the user asked for a Browser section)*:

| Section | Fields |
| --- | --- |
| Crawl | Concurrency Limit, Request Delay, Max Pages, Crawl Depth |
| Scope | Crawl scope, Include patterns, Exclude patterns |
| Requests | User-Agent, Respect robots.txt, robots.txt User-Agent |
| Browser | JavaScript rendering, Block images/media/fonts, Wait for network idle (ms), Screenshots, Window size |

```
╭────────────────────────────── Crawl Options ──────────────────────────────╮
│                │                                                          │
│   Crawl        │ > JavaScript rendering:        On (headless Chromium)    │
│   Scope        │   Block images, media, fonts:  No                        │
│   Requests     │   Wait for network idle (ms):  5000                      │
│ ▸ Browser      │   Screenshots:                 Full page                 │
│                │   Window size:                 Medium desktop 1366×768   │
│                │                                                          │
│                │   Each browser page uses about 100–300 MB of memory.     │
│                │                                                          │
├────────────────┴──────────────────────────────────────────────────────────┤
│ Tab/Shift+Tab: section • ↑↓: field • Enter: edit/toggle • ←/→: change     │
│ value • Esc: close & save                                                 │
╰───────────────────────────────────────────────────────────────────────────╯
```

- Tab and Shift+Tab move between sections; the sidebar marks the current one. ↑/↓ move between the section's
  fields. Enter edits a number or text field, or toggles a two-value field. ←/→ change toggles and step through
  multi-value fields (Screenshots, Window size, User-Agent preset, Crawl scope). *(My call: Tab is free on this
  screen, and ←/→ already change values.)*
- Window size: ←/→ step through the presets. On Custom, Enter edits the size as `WIDTHxHEIGHT` (for example
  `1440x900`); an invalid entry is refused with a message and the old value kept.
- With rendering off, the other Browser fields are shown greyed out and can't be changed. Their values are kept.
- The memory note shows in the Browser section when rendering is on. Concurrency is not clamped. *(My call: the
  default concurrency of 5 is about 0.5–1.5 GB.)*
- The runtime-only and read-only modes keep their notes and rules. Locked fields are greyed out in every
  section.
- Field logic (labels, value stepping, the custom size parser) lives in pure helpers next to `options-mode.ts`,
  tested without rendering, as today.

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
- One Chromium per crawl, launched headless with Chromium's sandbox on when the crawl starts, and closed when it
  stops, finishes or aborts. `MUMBLING_TOAD_NO_SANDBOX=1` turns the sandbox off for machines that can't run it.
  *(Revised during implementation after a security review.)*
- A fresh browser context per render, closed afterwards, so cookies, storage, service workers and pop-ups never
  carry over between pages. Each has `ignoreHTTPSErrors: true` (as the HTTP crawler ignores TLS errors), the
  crawl's User-Agent, the viewport (size, and `isMobile`/`hasTouch` for mobile presets), service workers
  blocked, and Chromium's local-network-access permission (no private-network guards). Pop-ups are closed.
- Waiting, the screenshot and reading the page share one deadline, `renderWaitMs` + 30 s; past it the render
  fails as a page error. The screenshot has its own bound inside it, ending min(5 s, half the grace) before the
  deadline (and at most 30 s), so a slow or failed screenshot gives the HTML plus a screenshot error instead.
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
    acts on) is answered with an empty `204 No Content`, so the browser cancels it and keeps the current
    document, and its URL is kept as the page's client-side redirect target. The first one wins. *(Revised
    during implementation: aborting the navigation made Chromium commit its error page in place of the
    document.)* A navigation to the same URL, or one that changes only the `#fragment`, is ignored (a reload,
    not a redirect); URLs are compared parsed, so equivalent spellings of the input URL count as the same.
  - A navigation started while the page is still loading (during parsing) stops that load. Once one is
    intercepted, `load` gets a short grace (1 s), after which the DOM is read as it stands, even if the page-load
    timeout passes during the grace. *(Revised during implementation.)*
  - With `blockAssets` on, image, media and font requests (Playwright resource types `image`, `media`, `font`)
    are aborted. Off by default: everything loads.
  - Every other request (scripts, styles, XHR/fetch, frames, and assets when not blocked) goes to the network
    unchanged, to any host.
- Waiting: wait for `load`, then for the network to be idle for 500 ms, at most `renderWaitMs` after `load`.
  Then take the screenshot, if any, and read `page.content()`. Default 5 000 ms, matching Screaming Frog's AJAX
  timeout.
- The page load (to `load`) is capped by the crawl's navigation timeout (30 s). The request handler timeout grows
  by 30 s plus `renderWaitMs` plus 30 s for the screenshot when rendering is on.
- Result: `{ html: string; clientRedirect: string | null; screenshot: Buffer | null } | { error: string }`.

### Screenshots

- With `screenshots` set to `viewport` or `full-page`, each rendered page (the `html` branch, 4xx/5xx HTML
  included) gets a PNG, taken after the wait: `page.screenshot({ fullPage })`.
- Files, not database blobs *(user accepted my proposal)*: saved under a folder next to the crawl database,
  `<database name without extension>.screenshots/<session id>/<sha1 of the canonical URL>.png` (for the default
  database, `crawls.screenshots/3/ab12….png`). Written by the engine after the render, before the row is recorded.
- The path, relative to the database's folder, is stored on the page row in a new nullable `screenshot_path`
  column (a new schema migration). Rows without a screenshot have null.
- Page detail shows the path, and a key opens the file in the system viewer (`xdg-open`, `open`, or `start`,
  by platform; `wslview` first under WSL). A missing viewer shows a message with the path. *(My call: the key is
  `v`, unused in page detail.)*
- The CSV export gains a `screenshot` column with the absolute path. JSON includes it on each page.
- A failed screenshot (a page too tall, a crash) does not fail the render: the row gets no path and a console
  warning. A full-page screenshot is capped at 16 384 px tall, Chromium's own limit, by clipping.
- Restart deletes the session's screenshot folder along with its rows. Deleting a session deletes it too.
- The terminal never displays images: there is no inline preview.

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
  This holds for a 4xx/5xx HTML page too: if its render fails, its row is `'render-error'` (not
  `'http-error'`), and its `statusCode` keeps the real status.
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
  to the queue like any other request in flight. So is a render that completes just as the browser closes:
  nothing is recorded once the engine has stopped.
- Resume and restart launch a new browser when the session has `renderJs` on.

### Robots.txt and scope

- Unchanged for crawled URLs. The browser's asset requests do not check robots.txt or scope.

### TUI and docs

- The Options screen as above. Page detail as in Screenshots.
- README: setup (`pnpm exec playwright install chromium`), the new Options layout and keys, the Browser option
  rows, a "JavaScript rendering" section (what is rendered, asset blocking, the wait, screenshots and where they
  are saved, window sizes, client-side redirects, memory and speed), and the new CSV column and redirect type.
- The roadmap's F34 is marked done.

### Packaging

- `playwright` is a regular dependency and stays external to the tsup bundle (tsup leaves dependencies
  external by default). The app is run from a clone (see the README's install steps), so
  `pnpm exec playwright install chromium` works from the repo. *(My call.)*

## Testing

- The renderer and the engine's rendering mode are tested against fixture sites with a real headless Chromium:
  a page that writes its title, headings and links with JavaScript; a script redirect; a meta refresh; a script
  that loads an asset from an unmapped host (allowed); a page that never goes idle (capped wait); a render
  failure (retried, then a `render-error` row from the raw HTML); a browser crash (requeued, no row); asset
  blocking on and off (an image request seen or not by the fixture server); a viewport screenshot and a
  full-page screenshot (PNG written, path on the row, dimensions match the viewport or exceed it); a mobile
  preset (`matchMedia` / `window.innerWidth` in the page reflects it); restart and delete removing screenshots.
- These tests need Chromium installed. When it is missing they fail with the install command, not skip: a
  skipped test would hide a broken mode. *(My call.)*
- Existing HTTP-mode tests stay unchanged and must still pass.

## Left to the builder

- Exact module boundaries inside the engine (a render step in the `html` branch is expected).
- How the renderer is injected for tests (a tuning seam like `innerHttpClient`).
- How to detect "Chromium missing" from Playwright's launch error.
- The Options component's internal structure, as long as the field logic stays in tested pure helpers.
- The schema migration's exact SQL.
