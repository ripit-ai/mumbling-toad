# MumblingToad

A terminal-based SEO crawler. Give it a site, and it crawls every page on that hostname, then shows status codes, titles, headings, canonicals and indexability in a live, scrollable table. When it finishes you can export the results to CSV and JSON.

Built with [Crawlee](https://crawlee.dev) (`CheerioCrawler`) for crawling and [Ink](https://github.com/vadimdemedes/ink) for the terminal UI.

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [The interface](#the-interface)
- [Keyboard and mouse controls](#keyboard-and-mouse-controls)
- [What gets collected](#what-gets-collected)
- [Indexability rules](#indexability-rules)
- [Exporting results](#exporting-results)
- [Crawl options](#crawl-options)
- [How the crawler behaves](#how-the-crawler-behaves)
- [Debug logging](#debug-logging)
- [Development](#development)
- [Project structure](#project-structure)
- [Known limitations](#known-limitations)

## Requirements

- **Node.js 26** (`^26.15.0`)
- **pnpm 12** (`^12.29.0`)
- A terminal at least **100 columns** wide. Narrower terminals show a resize message instead of the table.
- A terminal with mouse reporting (SGR mode) if you want wheel scrolling and clickable hints. Most modern terminals support it.

Both versions are declared in `devEngines` in `package.json` with `onFail: "download"`, so pnpm fetches the right Node.js and pnpm versions itself when yours don't match.

## Installation

```bash
git clone git@github.com:ripit-ai/mumbling-toad.git
cd mumbling-toad
pnpm install
pnpm build
```

pnpm 12 only runs dependency install scripts that are allowed in `pnpm-workspace.yaml`. Only `esbuild` is allowed; it downloads its native binary.

## Usage

Start with a URL to begin crawling immediately:

```bash
pnpm start https://example.com
```

Or start without one to get a URL prompt:

```bash
pnpm start
```

You can also run the built file directly: `node dist/cli.js https://example.com`.

The URL is normalized before crawling. `https://` is added if you leave out the scheme, and a trailing slash on the path is removed. Only `http` and `https` URLs are accepted.

### Command-line options

| Option | Description |
| --- | --- |
| `[domain]` | Site to crawl. If omitted, the app asks for it. |
| `--debug`, `-d [level]` | Write a debug log to `./mumbling-toad-debug.log`. Levels: `debug`, `info`, `warning` (the default when no level is given), `error`. |
| `--help` | Show help. |

## The interface

```
┌──────────────────────────────────────────────────────────┐┌─────────────────────┐
│ URL                         Status  Title       Indexable ││ Crawl Statistics    │
│ /                           200     Home        Yes       ││ Pages Crawled:  42  │
│ /about                      200     About us    Yes       ││ Pages in Queue: 17  │
│ /old-page                   404     Not Found   No        ││ Errors:          0  │
│ ...                                                       ││ ...                 │
└──────────────────────────────────────────────────────────┘└─────────────────────┘
 ↑↓ Scroll  ←→ Cols  Tab Switch  p Pause  s Stats  c Console  o Options  e Export  q Quit
```

- **Results table** (left): one row per crawled URL. Columns that don't fit are hidden; scroll sideways with ← and →. Columns, in priority order: URL, Status, Title, Indexable, Canonical, Time (ms), H1, Words, Meta Desc, Content Type. While you're at the bottom of the table it follows new rows as they arrive.
- **Statistics sidebar** (right, toggle with `s`): pages crawled, pages in queue, errors, elapsed time (excluding time spent paused), pages per second, average response time, unique URLs found, indexable and non-indexable counts, and breakdowns by status code class (`2xx`, `3xx`, ...) and content type. Hiding it gives the table the full terminal width, so more columns fit.
- **Status bar** (bottom): key hints, export confirmations, the latest error, and a `[C: n]` badge counting console messages.
- **Page detail**: press Enter on a row to see every field for that page.
- **Console panel**: press `c` to show crawler log messages and anything written to the console. It keeps the last 100 messages.

## Keyboard and mouse controls

### URL prompt

| Key | Action |
| --- | --- |
| Enter | Start crawling the entered URL |
| Ctrl+O | Open crawl options |
| Esc | Quit |

### Main screen

| Key | Action |
| --- | --- |
| ↑ / ↓ | Move the selected row (or scroll the sidebar when it has focus) |
| ← / → | Scroll table columns |
| `g` / `G` | Jump to the first / last row (`G` also turns follow mode on) |
| `f` | Resume following new rows |
| Enter | Open page detail for the selected row |
| Tab | Switch focus between the table and the sidebar (only while the sidebar is shown) |
| `s` | Show or hide the statistics sidebar |
| `p` | Pause or resume the crawl |
| `c` | Toggle the console panel |
| `o` | Open crawl options |
| `e` | Export results to CSV and JSON |
| `q`, Ctrl+C | Quit immediately |

### Page detail and options

| Key | Action |
| --- | --- |
| Esc / Enter | Close page detail |
| ↑ / ↓ | Choose an option |
| Enter | Toggle an on/off option, start editing a value, or save the edit |
| Esc | Cancel an edit, or close the options screen (changes made so far are kept) |

### Mouse

- The scroll wheel scrolls whichever panel has focus.
- While a crawl is running, clicking a hint in the status bar (`p Pause`, `s Stats`, `c Console`, `o Options`, `e Export`, `q Quit`) does the same as pressing its key.

## What gets collected

For each page:

| Field | Source |
| --- | --- |
| URL / Final URL | The requested URL and the URL after redirects |
| Status | HTTP status code |
| Title | `<title>` text |
| H1 | Text of the first `<h1>` |
| Meta Desc | `<meta name="description">` content |
| Canonical | `<link rel="canonical">` href, as written in the page |
| Words | Number of whitespace-separated words in `<body>` |
| Time (ms) | Time from just before the request until the handler ran |
| Content Type | `Content-Type` response header |
| Indexable / reason | See [Indexability rules](#indexability-rules) |

Only HTML (`text/html`, `application/xhtml+xml`) is parsed. Other responses are still listed, with an indexability reason of `non-HTML content` and empty SEO fields.

## Indexability rules

A page is indexable unless one of these applies. Only the first matching reason is recorded.

1. **`noindex meta tag`**: `<meta name="robots">` contains `noindex`.
2. **`X-Robots-Tag noindex`**: the `X-Robots-Tag` response header contains `noindex` (case-insensitive).
3. **`canonical mismatch`**: the page has a canonical link, and it points to a different URL. Both URLs are compared after resolving the canonical against the page URL and removing fragments and trailing slashes.
4. **`HTTP <code>`**: the status code is 400 or higher.

Non-HTML responses are always non-indexable (`non-HTML content`).

## Exporting results

Press `e` (or click `e Export`) once at least one page has been crawled. Two files are written to the current working directory:

```
example-com-20261215-093012.csv
example-com-20261215-093012.json
```

The name is the target URL with the scheme removed and other non-alphanumeric characters replaced by `-`, followed by a UTC timestamp.

- **CSV**: one row per page with `url`, `finalUrl`, `statusCode`, `title`, `isIndexable`, `indexabilityReason`, `metaDescription`, `h1`, `wordCount`, `responseTimeMs`, `contentType`.
- **JSON**: `{ crawlDate, stats, pages }`, where `pages` has every collected field (including `canonical`) and `stats` is the same data the sidebar shows.

You can export mid-crawl; the files contain the pages crawled so far.

## Crawl options

Open with `o` (main screen) or Ctrl+O (URL prompt).

| Option | Default | Status |
| --- | --- | --- |
| Concurrency Limit | 5 | Applied. Maximum parallel requests. |
| Request Delay (ms) | 200 | Applied. Wait before each request. |
| Max Pages | 10000 | Applied. The crawl stops after this many requests. |
| Crawl Depth | 10 | **Not applied yet.** Shown, but the crawler doesn't limit depth. |
| Respect robots.txt | on | **Not applied yet.** robots.txt is currently not checked. |
| JS Rendering | off | Not available (marked "coming soon"). |
| User-Agent | `MumblingToad SEO Crawler/1.0` | **Not applied yet.** Requests use the HTTP client's default headers. |

## How the crawler behaves

- **Scope**: links are followed only on the same hostname as the start URL. The port is ignored, so `example.com:8080` counts as the same host. Subdomains and external sites are not crawled.
- **Accepted responses**: HTML is parsed for links and SEO data. XML and JSON are downloaded and recorded. Other content types (images, PDFs, ...) are recorded as non-HTML from the error Crawlee raises when it rejects them, without counting as errors.
- **Errors**: requests that still fail after Crawlee's retries count as errors and appear in the status bar and console.
- **TLS**: invalid or self-signed certificates don't stop the crawl. This keeps sites with certificate problems auditable.
- **HTTP client**: Crawlee 4's default `impit` client, which sends browser-like TLS fingerprints and headers.
- **Storage**: the request queue and crawl state are kept in memory. Nothing is written to a `./storage` directory, and every run starts fresh.
- **Pause**: pausing stops new requests from starting; requests already in flight finish. Elapsed time and pages per second exclude paused time.
- **Quit**: `q` or Ctrl+C stops the crawler immediately without waiting for in-flight requests.

## Debug logging

```bash
pnpm start https://example.com --debug info
```

With `--debug`, crawler log messages, captured console output and crawl errors at or above the chosen level are appended to `./mumbling-toad-debug.log` in the current directory. ANSI color codes are removed. Crawlee's messages at the same level also appear in the in-app console panel.

Without `--debug`, Crawlee's own logging is turned off; crawl errors and console output still appear in the console panel.

## Development

```bash
pnpm dev          # Run from source with tsx (debug logging at "debug" level)
pnpm build        # Bundle src/cli.tsx to dist/ with tsup (ESM + type declarations)
pnpm start        # Run the built CLI
pnpm test         # Run the Vitest suite once
pnpm lint         # ESLint over .ts/.tsx files
pnpm exec tsc --noEmit   # Type-check
```

Tests sit next to the code they cover (`*.test.ts`). They cover SEO extraction, URL handling, exports, scrollbar math, mouse parsing, console capture and debug logging. The crawl engine itself has no unit tests. To check crawling end to end, point the app at a small local site, for example one served by `python3 -m http.server`.

### Dependency policy

pnpm 12 refuses packages published within its minimum release age (about a day). If an install fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, wait or choose an older version. Don't add `minimumReleaseAgeExclude` entries without reviewing the package.

## Project structure

```
src/
├── cli.tsx               Entry point: parses flags, renders <App>
├── app.tsx               App state, key and mouse handling, wires the engine to the UI
├── constants.ts          Defaults, table column definitions, minimum terminal width
├── crawler/
│   ├── engine.ts         CrawlEngine: wraps CheerioCrawler, stats, pause/resume/abort
│   ├── extractor.ts      Pulls SEO fields and indexability out of each page
│   ├── tui-logger.ts     Routes Crawlee's logs into the UI console panel
│   └── types.ts          PageData, CrawlStats, CrawlOptions, callback types
├── components/           Ink components: table, sidebar, status bar, prompt,
│                         options, page detail, console panel
├── export/               CSV and JSON writers
├── hooks/use-mouse.ts    Mouse event subscription
├── mouse-parser.ts       SGR mouse escape sequence parser
├── console-capture.ts    Captures console.* output for the console panel
├── debug-logger.ts       --debug log file writer
├── scrollbar.ts          Scrollbar geometry
└── utils.ts              URL normalization and validation
```

## Known limitations

- Crawl Depth, Respect robots.txt and User-Agent options are not applied yet (see [Crawl options](#crawl-options)).
- Opening and closing Options during a crawl restarts the crawl from the start URL, even if nothing changed. Rows already in the table stay, so pages can appear twice. Set options from the URL prompt (Ctrl+O) before crawling to avoid this.
- No JavaScript rendering; pages that build their content client-side show only the server-rendered HTML.
- Canonical is not included in the CSV export (it is in JSON).
- `package.json` has no `bin` entry, so the app is run through `pnpm start` or `node dist/cli.js` rather than a global `mumbling-toad` command.
- Results are held in memory, so very large crawls are limited by available RAM.

## License

ISC (as declared in `package.json`).
