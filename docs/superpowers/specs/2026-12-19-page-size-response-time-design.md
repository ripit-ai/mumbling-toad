# Page size and response time (design)

Roadmap item F31. Approved in conversation on 2026-12-19.

## Intent

Cheap performance hints without a browser: record how fast the server answered and how big its HTML is, and
flag the slow and the heavy pages.

## Today

- `responseTimeMs` starts after the request delay (the bug the roadmap describes is already fixed), but stops
  when the request handler runs. It includes the body download, HTML parsing and any wait for a busy CPU, so
  a fast server can look slow.
- HTML size isn't recorded. `Content-Length` can't supply it: it can be missing, or the compressed size.

## Goals

- **Time to first byte** (`ttfbMs`): from sending the request to receiving the response headers. It includes
  connection setup when a new connection is opened. Every row with a response has it.
- **HTML size** (`htmlBytes`): bytes of HTML received, uncompressed. Only rows whose HTML body was downloaded
  have it; redirects, non-HTML, 429 and 5xx rows don't.
- **Response time** (`responseTimeMs`, same name): now stops when the download ends, or at the headers when no
  body is read. Averages may be lower than in sessions crawled before.
- New issue category **Performance** (`performance`), page scope, last in category order:
  - `performance-slow-response` (warning, medium): TTFB over 1000 ms on a 2xx or 3xx response. Detail: `1234 ms`.
  - `performance-large-html` (warning, medium): HTML over 2 MB (2 × 1024 × 1024 bytes) on a 2xx response.
    Detail: the size, e.g. `3.5 MB`.
- Both values in the page detail, the pages CSV and the JSON export. A sortable **HTML Size** column, last in
  the Pages table.
- Sessions from before have neither value: shown blank, no issues, and a comparison against one doesn't
  report these issues as new.

Both issues are warnings because speed varies between runs: `--fail-on` and `--fail-on-new` count only type
*issue*, so a slow moment can't fail a build.

The 2 MB limit is Googlebot's for Search: it "crawls the first 2MB of a supported file type", applied "on the
uncompressed data"
([source](https://developers.google.com/search/docs/crawling-indexing/googlebot), read 2026-12-19). Google doesn't say whether
it means 2 MB or 2 MiB; we use 2 MiB, like the other size thresholds.

## JavaScript rendering

Rendering changes none of these values. They come from the HTTP fetch that precedes the render, including on a
page whose render fails. The README must say they aren't page-load figures: a JavaScript app can send a tiny
shell quickly and still be slow for visitors.

## Non-goals

Page weight with images, CSS and scripts; compressed transfer size; render time and rendered DOM size;
configurable thresholds (F33); Core Web Vitals (F35).

## Approaches

1. **Measure in the HTTP client (chosen).** The only place that sees the headers arrive and the body stream
   before parsing.
2. Measure in the request handler. Less code, but the headers' arrival is already past, and parsing is included.
3. Use Chromium's timing. Only covers rendered crawls, and the document there is served by us, not the server.

## How it works

`ManualRedirectHttpClient` times each request and counts body bytes as they stream through, without buffering.
It keeps the result in a `WeakMap` keyed by the `Response` it returns. crawlee passes that same object to the
handler, which reads it through `fetchMetrics(response)`.

Building the impit client takes tens of milliseconds, or up to a second on a busy machine, and happens on a
session's first request. So that it doesn't count as a slow server, the client is built before the clock starts,
by a send whose signal is already aborted: no request reaches the network. This applies only to impit itself, as
another client might ignore the signal.
