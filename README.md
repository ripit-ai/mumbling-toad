# MumblingToad

A terminal-based SEO crawler. Give it a site, and it crawls every page on that hostname, then shows status codes, titles, headings, canonicals and indexability in a live, scrollable table. It flags SEO issues by priority, and when it finishes you can export the results to CSV, JSON and Markdown.

Built with [Crawlee](https://crawlee.dev) (`CheerioCrawler`) for crawling and [Ink](https://github.com/vadimdemedes/ink) for the terminal UI.

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [Sessions and databases](#sessions-and-databases)
- [The interface](#the-interface)
- [Keyboard and mouse controls](#keyboard-and-mouse-controls)
- [What gets collected](#what-gets-collected)
- [Indexability rules](#indexability-rules)
- [Redirects](#redirects)
- [Links](#links)
- [List mode](#list-mode)
- [Headless mode](#headless-mode)
- [Images](#images)
- [Custom search and extraction](#custom-search-and-extraction)
- [Comparing crawls](#comparing-crawls)
- [Site structure](#site-structure)
- [XML sitemaps](#xml-sitemaps)
- [Analysis](#analysis)
- [Issues](#issues)
- [Exporting results](#exporting-results)
- [Crawl options](#crawl-options)
- [Sites that need credentials](#sites-that-need-credentials)
- [Crawl scope](#crawl-scope)
- [JavaScript rendering](#javascript-rendering)
- [Accessibility](#accessibility)
- [Spelling](#spelling)
- [How the crawler behaves](#how-the-crawler-behaves)
- [Debug logging](#debug-logging)
- [Development](#development)
- [Project structure](#project-structure)
- [Known limitations](#known-limitations)

## Requirements

- macOS (Apple silicon or Intel), Windows (x64) or Linux (x64 or ARM64, with glibc). The download includes everything else.
- A terminal at least **100 columns** wide. Narrower terminals show a resize message instead of the table.
- A terminal with mouse reporting (SGR mode) if you want wheel scrolling and clickable hints. Most modern terminals support it.

## Installation

Download the file for your computer from the [latest release](https://github.com/ripit-ai/mumbling-toad/releases/latest):

| Computer | File |
| --- | --- |
| Mac with Apple silicon (M1 or later) | `mumbling-toad-<version>-macos-arm64.tar.gz` |
| Mac with an Intel processor | `mumbling-toad-<version>-macos-x64.tar.gz` |
| Windows | `mumbling-toad-<version>-windows-x64.zip` |
| Linux, x64 | `mumbling-toad-<version>-linux-x64.tar.gz` |
| Linux, ARM64 | `mumbling-toad-<version>-linux-arm64.tar.gz` |

To update, download the new version and replace the folder. Your crawls and settings are kept elsewhere, so they stay. The app never checks for updates itself.

### Mac and Linux

Unpack it, then run it:

```bash
tar -xzf mumbling-toad-1.1.0-macos-arm64.tar.gz
./mumbling-toad-1.1.0-macos-arm64/mumbling-toad https://example.com
```

To run it as `mumbling-toad` from any folder, link to it from a folder on your `PATH`. Keep the unpacked folder where it is, because the link points into it:

```bash
sudo mkdir -p /usr/local/bin
sudo ln -sf "$PWD/mumbling-toad-1.1.0-macos-arm64/mumbling-toad" /usr/local/bin/mumbling-toad
```

The downloads aren't signed, so macOS may refuse to open one that came through a browser. If it does, remove the mark the browser put on it, and run it again:

```bash
xattr -dr com.apple.quarantine mumbling-toad-1.1.0-macos-arm64
```

### Windows

Right-click the file, choose **Extract All**, then open a terminal in the extracted folder that contains `mumbling-toad.cmd` and run:

```powershell
.\mumbling-toad https://example.com
```

To run it as `mumbling-toad` from any folder, add that folder to your `Path` (search Windows for "environment variables").

The downloads aren't signed, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**. To avoid the warning, open the zip file's **Properties** and tick **Unblock** before you extract it.

### Checking the download

Each release has a `SHA256SUMS.txt`. The checksum of your file should match its line there:

```bash
shasum -a 256 mumbling-toad-1.1.0-macos-arm64.tar.gz    # Mac
sha256sum --check --ignore-missing SHA256SUMS.txt       # Linux, with both files in this folder
```

```powershell
Get-FileHash mumbling-toad-1.1.0-windows-x64.zip        # Windows
```

### Running from source

You need pnpm 12 (`^12.29.0`). Node.js 26 (`^26.15.0`) is fetched by pnpm if yours doesn't match, as both are declared in `devEngines` in `package.json` with `onFail: "download"`.

```bash
git clone https://github.com/ripit-ai/mumbling-toad.git
cd mumbling-toad
pnpm install
pnpm build
pnpm start https://example.com
```

Where this README says `mumbling-toad`, use `pnpm start`.

## Usage

Start with a URL to begin crawling immediately:

```bash
mumbling-toad https://example.com
```

Or start without one to get a URL prompt:

```bash
mumbling-toad
```

The URL is normalized before crawling. `https://` is added if you leave out the scheme, and a trailing slash on the path is removed. Only `http` and `https` URLs are accepted.

### Command-line options

| Option | Description |
| --- | --- |
| `[domain]` | Site to crawl. If omitted, the app asks for it. |
| `--debug`, `-d [level]` | Write a debug log to `./mumbling-toad-debug.log`. Levels: `debug`, `info`, `warning` (the default when no level is given), `error`. |
| `--db <path>` | Crawl database to use. See [Sessions and databases](#sessions-and-databases). |
| `--list <source>` | Crawl only the URLs of a list, following no links: a file, `-` (stdin, with headless mode) or the URL of an XML sitemap. See [List mode](#list-mode). |
| `--config <file.json>` | Crawl settings from a file, in place of your saved defaults. See [Settings files](#settings-files). |
| `--auth <file.json>` | Credentials for a site that needs them. See [Sites that need credentials](#sites-that-need-credentials). |
| `--sessions` | Print the sessions in the database and exit. |
| `--resume <id>` | Continue a session. |
| `--restart <id>` | Clear a session's data and crawl it again. |
| `--open <id>` | Browse a session read-only (and export it). |
| `--delete-session <id>` | Delete a session (asks y/N unless `--yes`). |
| `--headless` | Crawl without the interface. See [Headless mode](#headless-mode) for `--max-pages`, `--export`, `--output-dir`, `--fail-on`, `--compare-with` and `--fail-on-new`. |
| `--install-browser` | Download the browser that [JavaScript rendering](#javascript-rendering) needs, and exit: 0 when it is installed (or already was), 1 when it failed. |
| `--version` | Show the version. |
| `--help` | Show help. |

### Sessions and databases

Every crawl is stored in a SQLite database as a session, so crawls survive a quit or crash and can be reopened, resumed, exported and deleted later.

- **Default path**: Linux `$XDG_DATA_HOME/mumbling-toad/crawls.db` (else `~/.local/share/mumbling-toad/crawls.db`); macOS `~/Library/Application Support/mumbling-toad/crawls.db`; Windows `%LOCALAPPDATA%\mumbling-toad\crawls.db`. Use `--db <path>` to keep a project's crawls in its own file. Files that aren't this app's database (or are from a newer version) are refused and left untouched.
- **New session**: created when a crawl starts, so cancelling the URL prompt leaves nothing behind.
- **Resume** (`--resume <id>`, or `r` on the sessions screen) continues from the stored queue. Pages already crawled are kept and URLs that were in flight are crawled again. Before it starts you see the Options screen with only Max Pages, Concurrency Limit and Request Delay editable; the rest (scope, depth, robots.txt, meta robots, User-Agent) stay as they were. A session that has reached its Max Pages opens the same step so you can raise it; if you don't, it opens read-only.
- **Restart** (`--restart <id>`, or `R`) deletes the session's pages and queue and crawls it again from its start URL under the same id, with the same runtime-only Options step. Its start URL, crawl scope and other settings stay as they were: crawling a different host needs a new crawl.
- **Open** (`--open <id>`, or `v`) browses a session without crawling. Export works as usual.
- **Locking**: a session being crawled by another live process can't be resumed, restarted or deleted ("session N is being crawled by process P"). A `running` or `paused` session with no heartbeat for 30 seconds, or whose process is gone, is shown as `interrupted` and can be resumed.
- **Sessions screen**: press Ctrl+S at the URL prompt. Up/Down select, `r` resume, `R` restart (asks y/N), `v` view read-only, `d` delete (asks y/N), Esc back.

## The interface

```
[1] Pages  [2] Issues  [3] Images                  filter: 4xx  sort: URL ↑  x clear
┌──────────────────────────────────────────────────────────┐┌─────────────────────┐
│ URL                         Status  Title       Indexable ││ Crawl Statistics    │
│ /                           200     Home        Yes       ││ Pages Crawled:  42  │
│ /about                      200     About us    Yes       ││ Pages in Queue: 17  │
│ /old-page                   404     Not Found   No        ││ Errors:          0  │
│ ...                                                       ││ ...                 │
└──────────────────────────────────────────────────────────┘└─────────────────────┘
 / Search  F Filter  S Sort  1/2/3 View  p Pause  c Console  e Export  E Exports  q Back
```

- **Tab line** (top): the current view (`1` Pages, `2` Issues, `3` Images, `4` Custom, `5` Compare, `6` Structure) and, on the right, the active filters and sort. With a drill-down active it also shows the issue or image.

- **Results table** (left): one row per crawled URL. Columns that don't fit are hidden; scroll sideways with ← and →. Columns, in priority order: URL, Status, Title, Indexable, Redirect To, Canonical, Time (ms), H1, Words, Meta Desc, Content Type, Depth, Inlinks, Score, Sitemap, HTML Size. Redirect To is the target of a redirect or meta refresh row; Inlinks is the number of hyperlinks pointing at the page, filled in by the [analysis](#analysis) (empty until it has run). While you're at the bottom of the table it follows new rows as they arrive.
- **Statistics sidebar** (right, toggle with `s`): pages crawled, pages in queue, errors, elapsed time (excluding time spent paused; it counts every second during a crawl and, for a stopped or stored session, shows how long its last run took), pages per second, average response time, unique URLs found, indexable and non-indexable counts, and breakdowns by status code class (`2xx`, `3xx`, ...) and content type. Hiding it gives the table the full terminal width, so more columns fit.
- **Status bar** (bottom): key hints (`s` statistics, `o` options, `←→` columns and Tab focus still work, but no longer fit in the hints), export confirmations, the latest error, `Analyzing: <step> (<n>/<total>) <pct>%` while the analysis runs, and a `[C: n]` badge counting console messages. When no crawl is running, `a Analyze` replaces the pause hint.
- **Issues view** (press `2`): one row per issue that at least one page has, with its type, priority, category and URL count. See [Issues](#issues).
- **Images view** (press `3`): one row per image URL, with its status, type, size and the pages that show it. See [Images](#images).
- **Custom view** (press `4`): each page's custom search and extraction results. See [Custom search and extraction](#custom-search-and-extraction).
- **Compare view** (press `5`, or `C` to choose the session): what changed since another crawl. See [Comparing crawls](#comparing-crawls).
- **Structure view** (press `6`): the crawl as folders, with URL and issue counts. See [Site structure](#site-structure).
- **Page detail**: press Enter on a row to see every field for that page, including its issues, link score, inlink counts and the [redirect chain](#redirects) it belongs to (a chain of more than 3 URLs shows its first and final URL). Tab switches between the Fields, Issues, Inlinks and Outlinks sections; the Inlinks list has a Status column with each linking page's status code. The Screenshot field shows the saved screenshot's path (or `—`), and `v` opens it in the system image viewer. The Issues section lists that page's issues with details. The lists show every edge type in their Type column (hyperlink, canonical, redirect, meta-refresh, javascript-redirect), while the Inlinks field counts hyperlinks only.
- **Console panel**: press `c` to show crawler log messages and anything written to the console. It keeps the last 100 messages.

## Keyboard and mouse controls

### URL prompt

| Key | Action |
| --- | --- |
| Enter | Start crawling the entered URL |
| Ctrl+O | Open crawl options |
| Ctrl+S | Open the sessions screen |
| Esc | Quit |

### Sessions screen

| Key | Action |
| --- | --- |
| ↑ / ↓ | Select a session |
| `r` | Resume (shows the Max Pages / Concurrency / Request Delay step first) |
| `R` | Restart, after a y/N confirmation |
| `v` | View read-only |
| `d` | Delete, after a y/N confirmation |
| Esc | Back |

Sessions in use by another process show `(in use by <pid>)` and can't be resumed, restarted or deleted.

### Main screen

| Key | Action |
| --- | --- |
| ↑ / ↓ | Move the selected row (or scroll the sidebar when it has focus) |
| ← / → | Scroll table columns |
| `g` / `G` | Jump to the first / last row (`G` also turns follow mode on) |
| `f` | Resume following new rows. Follow is turned off while the table is sorted by a column, with a "Follow is off while sorted" message; clear the sort to follow again |
| `/` | Search URLs and titles (case-insensitive substring). Enter applies, Esc closes and clears the search |
| `F` | Quick filter menu: All, 2xx, 3xx, 4xx, 5xx, No response, Indexable, Non-indexable, HTML, Non-HTML. One filter per kind (status, indexability, HTML) stacks with the search; All clears the quick filters |
| `S` | Sort: each column ascending, then descending, then back to crawl order |
| `x` | Clear the search, the quick filters and an Issues or Images drill-down (the sort stays). Esc does not clear the drill-down; it only closes the search box |
| `1` / `2` / `3` / `4` / `5` / `6` | Pages view / [Issues view](#issues) / [Images view](#images) / [Custom view](#custom-search-and-extraction) / [Compare view](#comparing-crawls) / [Structure view](#site-structure) |
| `C` | Compare with another session of the database ([Comparing crawls](#comparing-crawls)) |
| Enter (Issues view) | Drill down: the Pages view, showing only the pages that have the selected issue |
| ↑ / ↓ (Issues view) | Select an issue; its description and fix show below the list |
| Enter (Images view) | Drill down: the Pages view, showing only the pages that show the selected image |
| ↑ / ↓, PgUp / PgDn, Home / End (Images view) | Select an image; its full URL and alt text show below the list |
| Enter | Open page detail for the selected row |
| Tab | Switch focus between the table and the sidebar (only while the sidebar is shown) |
| `s` | Show or hide the statistics sidebar |
| `p` | Pause or resume the crawl (a paused crawl can't be resumed while an `a` analysis runs) |
| `a` | Run the [analysis](#analysis) again (when paused, finished, stopped or opened read-only; ignored while crawling) |
| `c` | Toggle the console panel |
| `o` | Show crawl options (read-only while a session is open; changes apply to the next session) |
| `e` | Export the current view: in Pages, the rows matching the search, filters and sort as CSV and JSON; in Issues, every issue as CSV; in Images, every image as CSV; in Structure, the [site structure](#site-structure) as a web page |
| `E` | Exports menu: the whole session as pages, issues, images, broken links, redirect chains, a Markdown summary, the site structure, the link graph and more (see [Exporting results](#exporting-results)) |
| `q` | Back to the URL prompt; a running crawl is stopped and saved (resume it from the sessions screen) |
| Ctrl+C | Quit immediately |

### Page detail and options

| Key | Action |
| --- | --- |
| Esc | Close page detail (Enter also closes it on the Fields section) |
| Tab / Shift+Tab | Switch between the Fields, Issues, Inlinks and Outlinks sections |
| ↑ / ↓, PgUp / PgDn | Scroll the Fields section, or move through an Inlinks or Outlinks list (as many rows per page as the terminal height allows) |
| Enter | On an Inlinks or Outlinks row, open that page's detail (or show "Not crawled") |
| `v` | Open the page's screenshot in the system image viewer (only when it has one; shows "Opened screenshot", or a message with the path when there is no viewer) |
| Tab / Shift+Tab | Options: switch between the sections (Crawl, Scope, Requests, Browser, Content, Custom) |
| ↑ / ↓ | Options: move between the section's fields |
| Enter | Options: toggle an on/off option, start editing a value, or save the edit |
| ← / → | Options: change the value. Cycles the User-Agent presets, Crawl scope, Screenshots and Window size; toggles on/off options |
| `s` | Options: save all the settings to a file (asks for its path, and before replacing a file) |
| `d` | Options, before a crawl: save the settings as your defaults |
| Esc | Cancel an edit, or close the options screen (changes made so far are kept for the next crawl, but not written to a file) |

### Mouse

- The scroll wheel scrolls whichever panel has focus.
- While a crawl is running, clicking a hint in the status bar (`p Pause`, `c Console`, `e Export`, `E Exports`, `q Back`) does the same as pressing its key.

## What gets collected

For each page:

| Field | Source |
| --- | --- |
| URL / Final URL | The requested URL (redirects are not followed, so the final URL is the same; see [Redirects](#redirects)) |
| Status | HTTP status code |
| Title | `<title>` text |
| H1 | Text of the first `<h1>` |
| Meta Desc | `<meta name="description">` content |
| Canonical | `<link rel="canonical">` href, as written in the page |
| Words | Number of whitespace-separated words in `<body>` |
| Time (ms) | Time from sending the request to the end of the download (to the response headers when no body is read). The request delay and HTML parsing aren't included |
| Time to first byte | Time from sending the request to the response headers, including connection setup when a new connection is opened (page detail and exports) |
| HTML Size | Uncompressed size of the HTML the server sent. Empty for redirects, non-HTML, 429 and 5xx responses |
| Content Type | `Content-Type` response header |
| Indexable / reasons | See [Indexability rules](#indexability-rules) |
| Depth | Link distance from the start URL (0 for the start URL; a redirect target is one deeper than the redirect) |
| Redirect To / type | Target and type (`301`, `302`, `303`, `307`, `308`, `meta-refresh`, `javascript`) of a redirect row |
| Outlinks | Number of hyperlinks on the page |
| Inlinks / unique inlinks | Hyperlinks pointing at the page, and the number of distinct pages they come from (set by the [analysis](#analysis)) |

Time to first byte and HTML size are empty for pages crawled before MumblingToad recorded them. These figures describe the server and its HTML, not how fast the page loads for a visitor: a JavaScript app can send a tiny page quickly and still take seconds to show its content.

Only HTML (`text/html`, `application/xhtml+xml`) is parsed. Other responses are still listed, with an indexability reason of `non-HTML content` and empty SEO fields.

## Indexability rules

A page is indexable unless one of these applies. Every matching reason is recorded.

1. **`noindex meta tag`**: `<meta name="robots">`, or a meta tag named after the robots.txt User-Agent (e.g. `<meta name="mumblingtoad">`), says `noindex` or `none`.
2. **`X-Robots-Tag noindex`**: the `X-Robots-Tag` response header says `noindex` or `none` (case-insensitive). A value prefixed with another crawler's name (`googlebot: noindex`) is ignored; one prefixed with the robots.txt User-Agent applies.
3. **`canonical mismatch`**: the page has a canonical link, and it points to a different URL. Both URLs are compared after resolving the canonical against the page URL and removing fragments and trailing slashes.
4. **`HTTP <code>`**: the status code is 400 or higher.
5. **`redirect`**: the row is a redirect hop.
6. **`blocked by robots.txt`**: robots.txt disallows the URL, so it was never requested.
7. **`no response`**: the request failed (network error, timeout).

Non-HTML responses are always non-indexable (`non-HTML content`).

## Redirects

Redirects are not followed silently. Each hop is its own row with its status code (`301`, `302`, `303`, `307`, `308`), fetch status `redirect` and its target in Redirect To. A `<meta http-equiv="refresh">` is recorded the same way, with type `meta-refresh`, on the page that carries it. With [JavaScript rendering](#javascript-rendering) on, a script that sends the browser to another URL is recorded the same way with type `javascript` (edge type `javascript-redirect`). Targets that are in [scope](#crawl-scope) and pass the include/exclude patterns are queued one level deeper than the redirect; others stay on the row only and are never requested. That includes the start URL: `http://example.com` redirecting to `https://www.example.com` is followed (the www twin is always in scope), but a redirect to `shop.example.com` is followed only in Domain scope, and a redirect to another domain never is. Include patterns never apply to the start URL or its redirect chain; exclude patterns do.

An empty or malformed `Location` header gives a redirect row with no target and the error `invalid Location header`. Redirect loops end because every URL is fetched at most once.

After the crawl, the [analysis](#analysis) joins the hops into **redirect chains**: from the first URL to the page the chain ends on (which may be an error page or a URL that wasn't crawled), with the number of hops, the final status code, whether any hop is temporary (`302`, `303`, `307`, meta refresh or JavaScript redirect) and whether it loops. The page detail of any URL in a chain shows the whole chain. A chain is recorded for at most 100 hops; a longer one stops there, with its last recorded URL as the final URL and no final status.

## Links

Every fetched page's links are stored as a link graph: hyperlinks (with anchor text, `rel`, nofollow and whether the target is internal), the canonical link, and the redirect or meta refresh edge. The page detail's Inlinks and Outlinks sections list them a page at a time, so a page with thousands of links stays quick to open. Nofollow links are still followed. Only internal links that pass the include/exclude patterns are crawled; external hosts are never contacted as pages. With [JavaScript rendering](#javascript-rendering) on, the browser's own asset requests (scripts, styles, API calls, images) may go to any host; scope governs only the pages the crawl queues and fetches.

## List mode

List mode crawls exactly the URLs you give it, without following their links: a migration redirect map, a client's URL list, or URLs exported from Search Console.

```bash
mumbling-toad --list redirect-map.txt
mumbling-toad --list https://example.com/sitemap.xml
```

At the URL prompt you can also type the path of a list file instead of a domain.

- **Sources**: a text file with one URL per line; `-` to read the list from stdin (headless mode only, since the interface reads keys from stdin); or the URL of an XML sitemap, whose URLs (and those of the sitemaps an index lists) become the list.
- **Reading the list**: blank lines and lines starting with `#` are skipped and surrounding spaces trimmed. Only `http` and `https` URLs are kept (a line without a scheme counts as invalid), each once. At most 1,000,000 URLs are read. The console says how many URLs were read and how many lines were skipped.
- **What is crawled**: every listed URL, in list order, at depth 0, whatever its host. Links and canonical targets are recorded but not followed. Each listed URL's redirect chain (HTTP redirects, meta refresh and JavaScript redirects) is followed to its end, even onto another domain, every hop a row; the Depth column shows the hop. Images on the pages are checked when they are on a listed host. robots.txt is respected per host as usual. Sitemaps aren't read, and include/exclude patterns, crawl scope and Max Depth don't apply. Max Pages does.
- **Sessions**: the list is stored with the session, so resume and restart work as for any crawl (a restart crawls the same list). `--sessions` shows a list session as `list: <source> (<n> URLs)`.
- **Analysis**: results that need the link graph are skipped: no link score, and no orphan, single-inlink, unlinked-canonical or sitemap-orphan issues.

## Headless mode

Headless mode runs a crawl with no interface, for cron jobs and CI. It is on with `--headless`, and also when stdout is not a terminal (output piped or redirected) and a crawl or export was asked for.

```bash
# Nightly audit: exports into ./reports, fail the job on any high-priority issue
mumbling-toad https://example.com --headless --config crawl.json \
  --export pages,issues,broken-links --output-dir ./reports --fail-on high

# Check a redirect map from another tool
cat redirect-map.txt | mumbling-toad --list - --headless --export redirects

# Export a stored session again
mumbling-toad --open 12 --headless --export issues-summary

# Regression check: fail the job when this crawl has new high-priority issues (new 404s, say) since the last one
mumbling-toad https://example.com --headless --compare-with previous --fail-on-new high --export compare
```

- **What it runs**: a new crawl (a URL or `--list`), `--resume <id>`, `--restart <id>`, or, with `--open <id>`, only the exports and summary of a stored session.
- **Output**: a progress line on stderr every 5 seconds (`pages 812 · queued 4,120 · errors 3 · 14/s`), plus the crawl's warnings and errors. At the end, a summary on stdout: the session and its page count, pages by status class, and issues of type *issue* by priority (counted per page), then one `Exported <path>` line per file.
- **`--config <file.json>`**: crawl options as a JSON object with any of the Options screen's settings, by their names in the code (`maxPages`, `maxDepth`, `maxConcurrency`, `requestDelayMs`, `autoThrottle`, `respectRobotsTxt`, `respectMetaRobots`, `readSitemaps`, `crawlSitemapUrls`, `renderJs`, `blockAssets`, `renderWaitMs`, `screenshots`, `viewport`, `accessibility`, `spelling`, `spellingIgnore`, `userAgent`, `robotsUserAgent`, `include`, `exclude`, `crawlScope`, `customSearch`, `customExtraction`). The sides of `viewport` must be 200–4000 px. Unknown keys and bad values are refused before anything is written. Options can save such a file (see [Settings files](#settings-files)). On `--resume` and `--restart` only `maxPages`, `maxConcurrency` and `requestDelayMs` apply, as in the interface.
- **`--max-pages <n>`**: Max Pages for this run, over the config file.
- **`--export <list>`**: comma-separated, from `pages` (CSV and JSON), `issues`, `images`, `sitemaps`, `xml-sitemap`, `broken-links`, `redirects`, `issues-summary`, `custom`, `accessibility`, `structure`, `graphml`, `spelling`, `compare` (needs `--compare-with`). Written after the analysis, to `--output-dir` (default: the current directory, which must exist). The files are the ones the `E` menu writes.
- **`--fail-on high|medium|low`**: exit 2 when a page has an issue of type *issue* at that priority or above.
- **`--compare-with <id>|previous`**: after the summary, [compare](#comparing-crawls) the session with session `<id>`, or with `previous`, the latest earlier session of the same start URL (or list) that isn't running. Prints `Compared with session 12: 34 added · 5 removed · 120 changed · 40 new issues · 12 fixed`. With `previous` and no earlier session it says so on stderr and carries on. `--export compare` writes the comparison as `-compare.csv`.
- **`--fail-on-new high|medium|low`** (with `--compare-with`): exit 2 when the comparison has new issues of type *issue* at that priority or above. With `--fail-on` too, either one is enough.
- **Exit codes**: 0 finished; 1 usage error or failed crawl; 2 `--fail-on` or `--fail-on-new` matched; 130 interrupted. Ctrl-C (or SIGTERM) stops the crawl, leaves the session `stopped` and prints how to resume it; no exports are written.
- The headless-only flags without headless mode are refused, rather than silently ignored by the interface.
- **Rendering**: headless mode never asks to download the browser. If it is missing, the run stops before creating a session; run `mumbling-toad --install-browser` first.

A GitHub Actions job that audits a site every night and keeps the reports:

```yaml
on:
  schedule:
    - cron: '0 3 * * *'
jobs:
  audit:
    runs-on: ubuntu-latest
    env:
      VERSION: 1.1.0
    steps:
      - run: |
          curl -fsSL "https://github.com/ripit-ai/mumbling-toad/releases/download/v$VERSION/mumbling-toad-$VERSION-linux-x64.tar.gz" | tar -xz
          mkdir reports
          "./mumbling-toad-$VERSION-linux-x64/mumbling-toad" https://example.com --headless \
            --export pages,issues --output-dir reports --fail-on high
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: reports
          path: reports
```

To render JavaScript there, turn it on in a `--config` file, run `--install-browser` before the crawl, and set `MUMBLING_TOAD_NO_SANDBOX=1` (see [The browser](#the-browser)).

## Images

Images are not pages: they never appear in the Pages view and never count against Max Pages. The crawl records every `<img src>` of each HTML page it parses: the image URL (resolved like links, `data:` URIs skipped), its alt text (telling a missing alt attribute from an empty one) and whether it has `width` and `height` attributes. At most 1,000 images are kept per page.

Images on hosts inside the [crawl scope](#crawl-scope) that pass the include/exclude patterns are fetched once each, without downloading the body: the status code, content type and the size the server declares (`Content-Length`) are recorded, and redirects are followed hop by hop. They are fetched whatever the Max Depth, and robots.txt applies to them as to pages. External images are listed but never requested. A URL that answers with an `image/*` type (a link to an image, say) is recorded as an image too.

Press `3` for the Images view: one row per image URL in the order found, with its status (or `Not fetched`, `Blocked`, `No response`), type, size, the number of pages that show it and how many of those uses have no alt text. The footer shows the selected image's full URL and its alt text. Press Enter to see the pages that show the image in the Pages view (the tab line shows the drill-down; `x` clears it). `e` in the Images view exports every image as CSV.

Sessions crawled before this version keep their image URLs as non-HTML rows in the Pages view until they are crawled again.

## Custom search and extraction

Custom rules answer questions the built-in checks don't: "which pages lack the GTM snippet?", "list every product's price". Add them before a crawl, in Options (`o`) → **Custom**: **Custom search** and **Custom extraction** are lists like the include patterns (`a` add, Enter edit, `d` delete), one rule per line, at most 20 of each. Each rule starts with a name (letters, digits, spaces, `-`, `_`; unique across both lists), which becomes its column.

| Rule | Value per page |
| --- | --- |
| `GTM: contains googletagmanager.com/gtm.js` | how many times the text occurs in the page's HTML (case-insensitive) |
| `Analytics: contains /gtag\(['"]config/` | the same with a regex, written `/pattern/flags` (flags `m`, `s`; case-sensitive, so write `[Gg]` for either case) |
| `No canonical: !contains rel="canonical"` | the same count; the rule *hits* when it is 0 |
| `Price: text .product-price` | the text of each element the CSS selector matches |
| `Body: html main` | the inner HTML of each match |
| `OG image: attr meta[property="og:image"] @content` | an attribute of each match |
| `Images: count img` | the number of matches |
| `SKU: regex /"sku":"([^"]+)"/` | each regex match in the HTML (its first group when it has one) |

Regexes can't use backreferences or lookarounds, nor the `i` and `u` flags: without them a pattern that would backtrack forever (`(a+)+$`) falls back to a linear-time engine, so one bad rule can't stall the crawl. Search runs on the HTML the page was parsed from (the rendered HTML when [rendering](#javascript-rendering)). Several matches are joined with ` | `: at most 10, at most 1,000 characters. Rules run on every HTML page; a rule that fails on a page records an empty value and logs one warning. The rules are part of the session's options, so they can't change on a resume.

Press `4` for the Custom view: the URL and one column per rule. A `contains` column shows `found (3)` or `missing`, a `!contains` column `ok` or `found (2)`. ←/→ scroll the rule columns when they don't all fit. `F` shows only the pages where one rule hits (a search's condition is true, an extraction found something). Enter opens the page, whose detail lists every value under **Custom**. `e` exports the view's rows as CSV, as does **Custom search and extraction CSV** in the `E` menu and `--export custom`. In `--config`, the rules are the `customSearch` and `customExtraction` lists of strings.

## Comparing crawls

Compare a crawl with an earlier one, for example before and after a migration or a release. In a session, press `C` and choose the other session: the menu lists the database's other sessions, newest first, with the previous crawl of the same site (or list) first and marked `previous`. The Compare view (`5`) opens:

```
Compared with #12: +34 added · −5 removed · 120 changed · issues +40 new / −12 fixed
```

- **Added** and **removed** URLs: crawled rows in only one of the two sessions (URLs are matched by their text).
- **Changed** URLs: in both, with a different status code, fetch status, indexability, title, meta description, H1, canonical or redirect target, or a word count that moved by more than 10% and at least 20 words. The Details column names the changes, for example `status 200→404 · title · words 812→310`.
- **New** and **fixed issues**: a page's issue present in one session and not the other.

`F` chooses what the view lists (changes, which is added, removed and changed together, is the default). Enter opens the page. `e` exports the comparison as `-compare.csv` (`kind`, `url`, `details`, `issue_id`, `issue`, `priority`: every change, then every issue row). The comparison is computed when shown, so it follows a crawl that is still running. Analysis-scope issues (duplicates, orphans, ...) compare only after both sessions were analysed. In headless mode, `--compare-with` does the same after a crawl (see [Headless mode](#headless-mode)).

## Site structure

Press `6` for the Structure view: the crawled URLs as folders, largest first, to see which part of a site is big or has the problems. Each row shows its share of the folder above, its URLs, how many are indexable, and its issues and warnings (a page with several counts once for each). A narrow table leaves out the share, then the indexable count; `s` hides the sidebar for more room. Every crawled URL counts, including redirects, errors and URLs blocked by robots.txt.

| Key | Action |
| --- | --- |
| ↑ ↓ PgUp PgDn Home End | move |
| → | open a folder; on an open one, go in |
| ← | close a folder, or go to the one above |
| Space | open or close a folder |
| Enter | on a folder, show its pages in the Pages view, where filters, sorting and `e` work on them (`x` clears the folder); on a page, its detail |

A URL's folder is everything up to its last `/`, not counting the query string, so `/blog` is a page and `/blog/` a folder; the folder's own page is listed in it as `./`. A folder lists up to 500 entries, and Enter on the last line shows them all in Pages. During a crawl the counts refresh every 10 seconds, less often when a crawl is so large that counting takes a while.

The sidebar's **Crawl Depth** shows how many pages were fetched at each depth, with those past 10 together. It is left out while every page is at depth 0.

Two exports carry the structure out of the terminal:

- **Site structure (HTML)** (`e` in this view, the `E` menu, or `--export structure`): one web page, without scripts or outside requests, with the totals, the depths and the folder tree. It is meant to be read: it lists up to 200 entries per folder and about 20,000 altogether, and says where it left some out.
- **Link graph (GraphML)** (`E` menu or `--export graphml`): for Gephi, yEd, Cytoscape and similar tools. Each crawled URL is a node (`label`, `url`, `title`, `status`, `depth`, `indexable`, `inlinks`, `linkScore`; the last two need the [analysis](#analysis)). Each pair of pages joined by internal links or a redirect is one edge (`type`, `weight`: how many links, `nofollow`: true when all of them are). Links to URLs that weren't crawled and a page's links to itself are left out.

## XML sitemaps

At the start of a crawl MumblingToad reads the site's XML sitemaps: the `Sitemap:` lines of the start host's robots.txt (read for this even when Respect robots.txt is off), or `/sitemap.xml` when it names none. Sitemap index files are followed, `.xml.gz` sitemaps are decompressed, and plain-text sitemaps (one URL per line) are read too. Only sitemaps on hosts inside the [crawl scope](#crawl-scope) are requested, and their redirects are followed hop by hop within it; the include/exclude patterns don't apply to the sitemap files themselves. Reading is bounded: at most 1,000 sitemap files and 1,000,000 URLs per crawl, and 50 MB or 50,000 URLs per sitemap (the rest of a larger sitemap is ignored and the sitemap flagged).

With **Crawl sitemap URLs** on (the default), the in-scope URLs the sitemaps list that pass the include/exclude patterns are crawled after the pages found through links, at depth 1, and count toward Max Pages. A URL a link reaches first keeps its link depth. At Max Depth 0 they aren't crawled. The crawl doesn't finish while sitemaps are still being read, and a resumed session doesn't read them again once they were read in full. **Read XML sitemaps** off skips all of this.

The comparison shows up as issues in the Sitemaps category (after the [analysis](#analysis)), as a **Sitemap** column in the Pages table (`Yes`, `Yes (n)` when several sitemaps list the page, or `No`; sortable with `S`), and in page detail, which lists the sitemaps that list the page. The **Sitemaps CSV** export lists every sitemap read, and **XML sitemap** generates one from the crawl (see [Exporting results](#exporting-results)).

## Analysis

Some data needs the whole crawl: after a crawl finishes on its own (not when it is stopped or quit), MumblingToad runs an analysis phase before it reports the crawl complete:

1. **Redirect chains** (see [Redirects](#redirects)).
2. **Inlink counts**: Inlinks and unique inlinks for every page. Only hyperlinks count; canonical and redirect edges don't. Pages nobody links to get 0.

The status bar shows the progress, and the table refreshes when it is done. Press `a` to run it again, for example after pausing, on a stopped session, or on a session opened read-only. A session that another process is crawling is refused with a message. Re-running replaces the earlier results.

## Issues

Each page is checked against a catalogue of SEO issues. Every issue has a **type** (`issue`: broken or harmful, `warning`: worth a look, `opportunity`: an improvement, `info`: neutral), a **priority** (high, medium, low), a description and advice on how to fix it. Press `2` for the Issues view, which lists the issues that some page has, ordered by priority and then type, with the number of URLs affected. Select one with ↑ / ↓ and press Enter to see only its pages in the Pages view. The tab line shows the drill-down; `x` clears it (Esc does not). `e` in the Issues view exports every issue as CSV.

Page issues (a title that is too long, a missing canonical, a URL with uppercase characters) are found as each page is crawled and show up live. Issues that need the whole crawl (duplicate titles, links to broken pages, image and sitemap issues, redirect chains, orphan pages) are found by the [analysis](#analysis), so they appear after a crawl finishes or after `a`. A page's own issues are listed in the Issues section of its page detail, and the CSV export has an `issues` column.

| Category | Issues | Examples |
| --- | --- | --- |
| Response codes | 8 | 4xx, 5xx, no response, redirect chains and loops |
| Links | 3 | internal links to broken pages or redirects; uncrawlable links (`<a>` without `href`, `javascript:` links, `onclick` navigation; the page detail shows up to 5) |
| Sitemaps | 6 | in a sitemap but not linked, non-200 or non-indexable URLs in a sitemap, indexable pages in no sitemap, URLs in several sitemaps, sitemaps over 50,000 URLs or 50 MB (shown on the start page) |
| Images | 6 | broken, missing or empty alt text, alt text over 100 characters, missing width/height, over 100 KB |
| Page titles | 9 | missing, duplicate, too long or short (characters and pixels) |
| Meta descriptions | 7 | missing, duplicate, too long or short |
| Headings | 9 | H1 and H2 missing, duplicate, too long or multiple |
| Canonicals | 11 | missing, canonicalised, chains, HTTP header mismatch |
| Directives | 8 | noindex, nofollow, nosnippet, X-Robots-Tag only |
| URLs | 9 | uppercase, underscores, parameters, spaces, too long |
| Security | 11 | HTTP URLs, mixed content, forms on HTTP, missing security headers |
| Architecture | 3 | crawl depth, orphan pages, single inlink |
| Content | 6 | exact and near duplicate content (90% similar or more), low content (under 200 words), lorem ipsum placeholder text, soft 404 (a 200 page titled or headed "not found"); possible [spelling](#spelling) mistakes, when checked |
| Social | 7 | Open Graph title, description, image or URL missing, `og:url` not the canonical, X (Twitter) card missing or of an unknown type (indexable pages only; the page detail lists the tags under **Social**) |
| Hreflang | 8 | alternates that redirect, error or are noindex or canonicalised, missing return links (each judged only when the alternate was crawled; not in list mode), invalid codes (not ISO 639-1 / 3166-1 or `x-default`), missing self-reference, missing `x-default`, one code with several URLs (from `<link rel="alternate" hreflang>` and the `Link` header; internal alternates are crawled, and the page detail's Outlinks lists them as `hreflang`) |
| Structured data | 3 | JSON-LD that doesn't parse, JSON-LD without `@type`, no structured data on an indexable page (the page detail lists the JSON-LD `@type` and Microdata types, and the pages CSV has them as `schemaTypes`; validating them against Schema.org or Google's rich results is left to Google's Rich Results Test) |
| Performance | 2 | server takes over 1 second to start answering (2xx and 3xx responses), HTML over 2 MB uncompressed (Googlebot reads only the first 2 MB). Both are warnings, so a slow moment never fails `--fail-on` |
| Accessibility | 88 | page language missing; links, buttons and form fields without a name; with axe-core also contrast, ARIA, landmarks, tables and more (see [Accessibility](#accessibility)) |

Duplicate content compares a page's **content text**: the body text without `nav`, `footer`, scripts and styles, so a shared menu and footer don't make pages look alike. Exact duplicates share an MD5 hash of that text. Near duplicates are found with MinHash signatures of 3-word shingles (computed while crawling, so sessions crawled before this version have none). Both look only at indexable pages fetched OK.

The full list, with ids, types and priorities, is in `src/analysis/issues/` (one file per category, collected in `registry.ts`). The thresholds (title and description lengths in characters and pixels, H1 and H2 length, URL length, alt text length, image size, time to first byte, HTML size, crawl depth, low content words, near duplicate similarity) are in `src/analysis/issues/thresholds.ts`. They are constants for now; per-issue overrides are not built yet.

**Link score** is a 0 to 100 measure of how much internal link weight a page receives, computed by the analysis with an iterative PageRank over internal, followed hyperlinks (the top page is 100, on a log scale). It is empty until the analysis has run.

## Exporting results

Press `e` (or click `e Export`) once at least one page has been crawled, or `E` for the exports menu. Files are written to the current working directory, named after the target URL with the scheme removed and other non-alphanumeric characters replaced by `-`, then a UTC timestamp, then a suffix:

```
example-com-20261215-093012.csv
example-com-20261215-093012.json
example-com-20261215-093012-issues.csv
example-com-20261215-093012-images.csv
example-com-20261215-093012-sitemaps.csv
example-com-20261215-093012-sitemap.xml
example-com-20261215-093012-broken-links.csv
example-com-20261215-093012-redirects.csv
example-com-20261215-093012-issues.md
```

- `e` exports the current view. In Pages that is the rows matching the search, quick filters, drill-down and sort, as `.csv` and `.json`; the status bar names the file and the row count. In Issues it is `-issues.csv`, in Images `-images.csv`.
- `E` opens a menu of whole-session exports, ignoring the filters: **Full pages CSV + JSON** (`.csv`, `.json`), **All issues CSV** (`-issues.csv`), **Images CSV** (`-images.csv`, one row per image URL: `url`, `status`, `content_type`, `size_bytes`, `redirect_url`, `pages`, `no_alt`, `alt`), **Sitemaps CSV** (`-sitemaps.csv`, one row per sitemap read: `url`, `status`, `fetch_status`, `urls`, `size_bytes`, `index`, `parent`, `over_limit`, `error`), **XML sitemap (indexable pages)** (`-sitemap.xml`, the indexable 200 HTML pages; past 50,000 URLs, `-sitemap-1.xml`, `-sitemap-2.xml`, ... and a `-sitemap-index.xml` that places them at the site's root), **Broken links CSV** (`-broken-links.csv`, internal links to 4xx/5xx pages with their source pages), **Redirect chains CSV** (`-redirects.csv`, from the last analysis), **Issues summary (Markdown)** (`-issues.md`, counts by category), **Custom search and extraction CSV** (`-custom.csv`, one row per page with custom values: `url`, then one column per rule), **Accessibility CSV** (`-accessibility.csv`, one row per page and [accessibility](#accessibility) rule it breaks: `url`, `rule`, `impact`, `wcag`, `problem`, `elements`, `sample`, `engine`, `help`), **Site structure (HTML)** (`-structure.html`) and **Link graph (GraphML)** (`-links.graphml`), both described in [Site structure](#site-structure), and **Spelling CSV** (`-spelling.csv`, see [Spelling](#spelling)).

- **CSV**: one row per page with `url`, `finalUrl`, `statusCode`, `title`, `isIndexable`, `indexabilityReasons` (joined with `; `), `metaDescription`, `h1`, `wordCount`, `responseTimeMs`, `contentType`, `canonical`, `fetchStatus`, `crawlDepth`, `redirectUrl`, `redirectType`, `outlinksCount`, `inlinksCount`, `uniqueInlinksCount`, `screenshot` (the absolute path of the page's [screenshot](#screenshots), empty when it has none), and the audit columns `h1Second`, `h2`, `titleCount`, `metaDescriptionCount`, `h1Count`, `h2Count`, `linkScore`, `inSitemap` (the number of sitemaps that list the page), `schemaTypes` (the page's structured data types, joined with `, `), `ttfbMs`, `htmlBytes` and `issues` (the page's issue ids joined with `;`). The inlink columns and `linkScore` are empty until the [analysis](#analysis) has run. Cells that start with `=`, `+`, `-` or `@` are escaped so spreadsheets don't run them as formulas.
- **JSON**: `{ session, stats, pages }`, where `session` is the session's `id`, `startUrl`, `options`, `startedAt` and `endedAt`, `stats` is the same data the sidebar shows, and `pages` has every collected field. Each page carries `screenshotPath` (relative to the database's folder) and `screenshot` (absolute), both null without a screenshot.

You can export mid-crawl (the files contain the pages crawled so far) and from a session opened read-only with `v` or `--open`. Pages are read from the database in batches of 5,000 rows, so exporting a very large session doesn't load it all into memory.

## Crawl options

Open with Ctrl+O (URL prompt) to set them for a new crawl. `o` on the main screen shows them read-only: closing it never touches the crawl. When resuming or restarting a stored session only Concurrency Limit, Request Delay and Max Pages can be changed.

The screen has six sections in a left sidebar: **Crawl**, **Scope**, **Requests**, **Browser**, **Content** and **Custom**. Tab and Shift+Tab switch sections, ↑/↓ move between a section's fields, Enter edits or toggles, and ←/→ change values. The Browser fields are greyed out until JavaScript rendering is on, and once a crawl starts every field is locked except Concurrency Limit, Request Delay and Max Pages, which stay editable on resume and restart.

| Option | Default | Status |
| --- | --- | --- |
| Concurrency Limit | 5 | Applied. Maximum parallel requests. |
| Request Delay (ms) | 200 | Applied. Wait before each request. |
| Auto throttle | On | Applied. When the server answers 429 or 503, or stops answering, halve the parallel requests and add a delay (500 ms, doubling up to 10 s); after 20 good responses in a row and 10 s, step back toward the settings above. Each change is logged, the sidebar shows **Throttled** while it lasts, and headless progress lines end with `· throttled`. |
| Max Pages | 10000 | Applied. The crawl stops after this many pages (image fetches don't count). |
| Crawl Depth (0 = start only) | 10 | Applied. Links followed from the start URL; 0 crawls the start URL only. A redirect target counts as one level deeper. |
| Respect robots.txt | on | Applied. Disallowed URLs are recorded as `blocked by robots.txt` rows without being requested. |
| Read XML sitemaps | on | Applied (Scope). Read the site's sitemaps and compare them with the crawl (see [XML sitemaps](#xml-sitemaps)). |
| Crawl sitemap URLs | on | Applied (Scope). Crawl the in-scope URLs the sitemaps list, after the linked pages. |
| Respect meta robots | on | Applied. Links on a page whose robots meta tag or `X-Robots-Tag` says `nofollow` (or `none`), and links with `rel` `nofollow`, `sponsored` or `ugc`, are recorded but not crawled (see [How the crawler behaves](#how-the-crawler-behaves)). |
| JavaScript rendering | off | Applied. Render HTML pages in headless Chromium (see [JavaScript rendering](#javascript-rendering)). |
| Block images, media, fonts | off | Applied (Browser). Abort those requests in the browser. |
| Wait for network idle (ms) | 5000 | Applied (Browser). 0–60000; 0 reads the page at `load`. |
| Screenshots | Off | Applied (Browser). Off, Viewport or Full page. |
| Window size | Medium desktop 1366×768 | Applied (Browser). ←/→ step through the presets; on Custom, Enter edits `WIDTHxHEIGHT` (200–4000 px each side). |
| Accessibility (axe-core) | off | Applied (Browser). Run axe-core in every rendered page (see [Accessibility](#accessibility)). |
| Check spelling | off | Applied (Content). Look for spelling mistakes in each page's text (see [Spelling](#spelling)). |
| Ignored words | none | Applied (Content). Names and jargon the spelling check accepts, in any case; at most 1,000. |
| User-Agent | `MumblingToad SEO Crawler/1.0` | Applied to every request, robots.txt included. ←/→ cycles presets (MumblingToad, Googlebot Smartphone/Desktop, Bingbot, Chrome Desktop). |
| robots.txt User-Agent | `MumblingToad` | Applied. The token matched against robots.txt groups; each preset sets its own. |
| Include patterns (regex) | none | Applied. When any are set, only URLs matching one are crawled. |
| Exclude patterns (regex) | none | Applied. URLs matching any are not crawled. |
| Crawl scope | Subdomain | Applied. Which hosts may be requested: Subdomain or Domain (see [Crawl scope](#crawl-scope)). ←/→ or Enter toggles it. |

Patterns are case-insensitive regular expressions matched against the full URL; they never apply to the start URL (include patterns don't apply to its redirect chain either). An invalid pattern is rejected with its error when you enter it, as is one longer than 500 characters or a 51st pattern in a list. Patterns are not run on URLs longer than 2,048 characters: such a URL fails any include pattern and counts as excluded when any exclude pattern is set. On resume, scope options (crawl scope, depth, robots.txt, both User-Agents, patterns) stay as they were.

### Settings files

Options shows where its settings came from, such as `Settings: your defaults`, with `(edited)` once you change one. A new crawl starts from:

| Run | Settings |
| --- | --- |
| Interface | built-in defaults + your defaults |
| Interface with `--config` | built-in defaults + the file |
| Headless | built-in defaults |
| Headless with `--config` | built-in defaults + the file |

A config file replaces your defaults instead of adding to them, so the same file gives the same settings on any machine. After you view or resume a session, the next crawl from the URL prompt starts from that session's settings.

- **Your defaults:** press `d` in Options before a crawl. Only the settings that differ from the built-in defaults are saved. Delete the file to go back to the built-in defaults. It is kept at:
  - Linux: `$XDG_CONFIG_HOME/mumbling-toad/config.json`, or `~/.config/mumbling-toad/config.json`
  - macOS: `~/Library/Application Support/mumbling-toad/config.json`
  - Windows: `%APPDATA%\mumbling-toad\config.json`
- **A config file:** press `s` in Options, also while viewing a session, and give a path (relative to the current folder; `~/` works). Every setting is saved. Load it with `--config <file.json>`, in the interface or [headless](#headless-mode). Only headless mode accepts `--config` with `--resume`, `--restart` or `--open`, because a stored session keeps its own settings.

Both are JSON files that you can also edit by hand; [Headless mode](#headless-mode) lists the names. Bad values are refused when saving. A file with an unknown key or a bad value stops the app with a message before anything is crawled.

## Sites that need credentials

The crawler can send HTTP headers, basic auth and a client certificate (mTLS), so it can crawl a staging site or one behind Cloudflare Access. All parts are optional and can be combined:

```json
{
  "hosts": ["api.staging.example.com"],
  "headers": { "CF-Access-Client-Id": "${CF_ID}", "CF-Access-Client-Secret": "${CF_SECRET}" },
  "basicAuth": { "username": "audit", "password": "${STAGING_PASSWORD}" },
  "clientCertificate": { "cert": "client.pem", "key": "client.key", "passphrase": "${KEY_PASSPHRASE}" }
}
```

`${NAME}` is replaced by that environment variable when the crawl starts. A PFX certificate is written `{ "pfx": "client.p12", "passphrase": "..." }`. Paths are relative to the file they are in.

Supply it in one of two ways, in the interface or headless:

- **In a [config file](#settings-files)**, as the value of `"auth"`, or pointing to a file: `"auth": { "file": "staging-auth.json" }`. Use `${NAME}` references here. A secret written directly works, with a warning: it is stored in the crawl database and in config files you save. JSON exports hide it.
- **In a credentials file**, with `--auth staging-auth.json`. Secrets can be written directly, and are never copied anywhere else. Keep other users from reading it (`chmod 600`).

```bash
# A site behind Cloudflare Access, with a service token
export CF_ID=... CF_SECRET=...
mumbling-toad https://staging.example.com --config staging.json

# A site that requires a client certificate
mumbling-toad https://internal.example.com --auth mtls.json --headless
```

- **Who receives them:** the start URL's host and its `www` twin, and the `hosts` you name. Other hosts never do, also after a redirect, with Domain scope or from a rendered page's scripts. `hosts` entries mean `https://`; write `http://localhost:8080` to allow plain HTTP. Ports must match. A list crawl has no one site, so it needs `hosts`, and its credentials aren't used for a site you crawl after it.
- **Before the crawl** the app shows which credentials go where and from which variables, then asks the site once. If it answers 401 or 403, sends you to Cloudflare's login page or rejects the certificate, nothing is crawled and no session is created or changed. Check that line before using a config file or database from someone else: it can name any of your variables and any host. The log warns when the site's TLS certificate isn't trusted, because someone in between could then read the credentials; the crawl goes on. For a private certificate authority, set `NODE_EXTRA_CA_CERTS`.
- **Cloudflare Access:** the policy for the service token needs the action **Service Auth**.
- **Sessions** store the references and paths, not the secrets, and read them again on `--resume` and `--restart`. Add `--auth` to those to use another file.
- **In the interface**, credentials stay with one site. Crawling another one from the URL prompt drops them, and a message says so. Options shows them under Requests, and `d` leaves them out of your defaults.

Take care when crawling while logged in: the crawler follows every link, including ones that log out or delete something. Exclude them, for example with `"exclude": ["/logout", "/delete"]`.

Limits: there is no form login, digest auth or proxy support. Crawls with a client certificate use Node's HTTPS client, which doesn't look like Chrome to bot protection. In rendered pages, a frame from another host gets no headers, but Chromium may present the client certificate for its requests to the covered host. This hasn't been tested against a real Cloudflare Access site yet, only against local servers that behave like one.

## Crawl scope

The crawl scope decides which hosts the crawler may send a request to. Nothing outside it is ever requested: not pages, redirect hops, meta refresh targets or robots.txt. With [JavaScript rendering](#javascript-rendering) on, the browser's own asset requests (scripts, styles, API calls, images) may go to any host; scope governs only the pages the crawl queues and fetches. Links and redirects to hosts outside the scope are still recorded (as external links, or as the redirect's target on its row).

- **Subdomain** (default): the start URL's host and its www twin. Starting at `example.com` covers `example.com` and `www.example.com`; starting at `blog.example.com` covers `blog.example.com` and `www.blog.example.com`. Other subdomains count as external.
- **Domain**: every host under the start URL's registered domain, found with the public suffix list. Starting at `www.example.co.uk` covers `example.co.uk`, `shop.example.co.uk` and so on, but not `other.co.uk`. Hosting platforms on the list's private section count as suffixes too, so `alice.github.io` and `bob.github.io` (or two `netlify.app` sites) are separate domains. Wildcard-DNS services that aren't on the list, such as `nip.io`, are not: Domain scope there spans every `*.nip.io` host.

A start URL on an IP address, `localhost` or a single-label intranet name has no registered domain, so Domain scope covers that exact host (and its www twin), the same as Subdomain. Ports are ignored: `example.com:8080` is the same host as `example.com`. There are no private-network restrictions, so internal and staging hosts can be crawled like any other.

robots.txt redirects are followed for at most 5 hops and only within the scope; a robots.txt that redirects elsewhere is treated as missing, so everything is allowed. Sessions saved before this option existed open as Subdomain, and any host they had already moved to from the start URL's redirect stays in scope.

## JavaScript rendering

By default the crawler reads the HTML the server sends, so a page that builds its title, headings and links with JavaScript looks empty. Turn on **JavaScript rendering** (Options, Browser section) to audit what a browser shows instead.

### The browser

Rendering uses Chromium's headless shell, which isn't part of the download. When a crawl with rendering on is about to start and the browser is missing, the app offers to download it (about 120 MB, once). You can also crawl without rendering this time, or go back. Resuming or restarting a rendered session needs the browser, so there the choice is to download it or go back. Nothing is downloaded without asking.

To install it ahead of time, or for [headless mode](#headless-mode):

```bash
mumbling-toad --install-browser
```

It goes in Playwright's usual folder (`PLAYWRIGHT_BROWSERS_PATH` changes it), and a newer MumblingToad only downloads it again when it needs a newer build.

On Linux, Chromium also needs some system libraries. If they are missing, the error names them and how to install them. Ubuntu 23.10 and later, GitHub's Ubuntu machines included, can stop Chromium's sandbox from starting; the error then names `MUMBLING_TOAD_NO_SANDBOX=1`, which turns the sandbox off. Without it, a page that breaks out of Chromium has your user's access, so use it for sites you trust.

### How pages are rendered

- **What is rendered**: every HTML response the crawler would parse, 4xx and 5xx pages included. Each URL is still fetched as usual first (redirects, status codes, retries, robots.txt and scope are unchanged), then opened in Chromium with the fetched document served as the page, so the server isn't hit twice for it. Title, headings, word count, directives, canonical and links come from the rendered page; the status, response time, time to first byte, HTML size and content type on the row come from the HTTP fetch, so rendering doesn't change them. Non-HTML responses and redirects are never rendered.
- **Asset requests**: the browser's own requests (scripts, styles, XHR/fetch calls, images) go to any host. [Crawl scope](#crawl-scope) and the include/exclude patterns apply only to the URLs the crawl queues, and there is no private-network blocking, deliberately.
- **Isolation**: each page is rendered in a fresh browser context, so no cookies or storage carry over between pages, service workers are blocked and pop-ups are closed. Chromium runs with its sandbox on; `MUMBLING_TOAD_NO_SANDBOX=1` turns it off for machines that can't run it (the launch error names the variable).
- **Asset blocking**: with *Block images, media, fonts* on, those requests are aborted, which is faster and lighter. It's off by default, so everything loads.
- **The wait**: after the page's `load` event the renderer waits until the network has been idle for 500 ms, at most *Wait for network idle* ms (default 5000). Page load is capped at 30 s. Waiting, the screenshot and reading the page share one deadline of the wait plus 30 s; past it the render fails. The screenshot must finish a little before that deadline (up to 5 s is kept for reading the page), so a slow screenshot only costs the screenshot.
- **Window sizes**: Large desktop 1920×1080, Medium desktop 1366×768 (default), Small desktop / tablet 1024×768, Large mobile 414×896, Small mobile 360×640, or Custom. The mobile presets turn on the browser's mobile and touch mode. The User-Agent is always the crawl's User-Agent.

### Screenshots

With *Screenshots* set to Viewport or Full page, each rendered page gets a PNG taken after the wait. A full-page shot is clipped at 16,384 px tall. A failed screenshot doesn't fail the page; the row just has none.

- Files live next to the database, in `<database name>.screenshots/<session id>/<sha1 of the URL>.png` (for the default database, `crawls.screenshots/3/<sha1>.png`). Restarting a session or deleting it deletes its folder.
- The page detail shows the path and `v` opens the file in the system viewer (`open` on macOS, `explorer.exe` on Windows, `wslview` under WSL, otherwise `xdg-open`). The terminal never shows the image itself.
- The CSV has a `screenshot` column and the JSON a `screenshotPath` and `screenshot` on each page (see [Exporting results](#exporting-results)).

### Client-side redirects

If the page's script sends the browser to another URL, the row is recorded as a redirect with type `javascript` and a `javascript-redirect` link, keeps the fields extracted from the rendered page, and the target is followed under the same scope and pattern rules as a meta refresh (the target is sanitised like any other redirect). A meta refresh in the rendered page wins over a script redirect. Reloads and `#fragment` changes aren't redirects.

### Render failures

A page that fails to render (an error or a timeout) is retried like a 5xx. If it keeps failing, its row gets fetch status `render-error`, counted as an error, with `errorMessage` `render failed: <reason>`, indexability reason `render failed`, and its fields and links taken from the raw HTML, so it never looks like a page that rendered empty. This applies to a 4xx/5xx HTML page too: if its render fails it is `render-error` rather than `http-error`, and its status code column still shows the real status. Restart crawls it again. If Chromium crashes, the pages it was rendering go back on the queue; it is relaunched once, and a second crash stops the crawl with the session resumable.

### Memory and speed

Each open browser page uses roughly 100–300 MB of memory and a render takes several times as long as an HTTP fetch. Concurrency is your Concurrency Limit and isn't reduced for you, so lower it (the default 5 is about 0.5–1.5 GB) on a small machine.

## Accessibility

Two levels of checks, both reported as issues in the **Accessibility** category, in the page detail, in comparisons and in the Accessibility CSV:

- **Every crawl** checks what the HTML alone can prove: a page without a language (`html-has-lang`), and links, buttons, form fields and select boxes without a name (`link-name`, `button-name`, `label`, `select-name`). Missing `alt` text is under Images. These checks don't see stylesheets, so an element that only CSS hides can be reported.
- **With [JavaScript rendering](#javascript-rendering) and *Accessibility (axe-core)* on** (Options, Browser section, or `"accessibility": true`), [axe-core](https://github.com/dequelabs/axe-core) checks each rendered page for WCAG 2.0, 2.1 and 2.2 level A and AA and axe's best practices. Its result replaces the HTML checks for that page. A small page takes about 0.1 seconds more, one with thousands of elements a few seconds. If it fails or takes over 30 seconds, the page keeps its HTML checks and the log says so.

WCAG failures are issues, with high priority for axe's *critical* impact, medium for *serious* and low for the rest. Best practices are low priority opportunities. **`--fail-on` counts the WCAG failures**, the HTML checks included.

axe-core and the HTML checks can disagree about the same page, so a comparison leaves out the accessibility issues of pages that one crawl checked with axe-core and the other without.

Automated checks find only part of all accessibility problems, so a page without any isn't proven accessible. Content inside iframes, AAA rules, menus or dialogs that need a click, and what axe-core marks for manual review are not reported.

## Spelling

Turn on **Check spelling** (Options → **Content**, or `"spelling": true` in `--config`) to look for spelling mistakes in each page's title, meta description and text. It is made to raise few false alarms, so it doesn't find every mistake.

- **Where to see them:** the issue **Possible spelling mistakes** (a low-priority warning, so it never fails `--fail-on`), the page detail (`recieve → receive (2×)`), and the **Spelling CSV** (`E` menu or `--export spelling`), which lists each word once: `word`, `suggestion`, `pages`, `occurrences`, `language`, `example_url`. Up to 50 words are kept per page.
- **Names and jargon:** the words at the top of the CSV are on the most pages, so they are mostly names. Add them to **Ignored words**, where a whole column can be pasted (or `spellingIgnore`, a list of strings) and crawl again. A [settings file](#settings-files) keeps the list for the next crawls.
- **Not checked:** navigation, footers, code, addresses, select lists, text marked `translate="no"`, words in capitals or mixed case, words with digits, web addresses and file names. Capitalised words are taken for names, except where one starts a sentence and a lowercase word follows.
- **Language:** read from `<html lang>`. `en-US` is checked against American spelling; `en`, `en-CA` and pages without a language accept American and British; other English is checked against British, with `-ize` as well as `-ise`. A page whose text doesn't seem to be in its language reports nothing, and its detail says so.
- **Other languages** need a Hunspell dictionary, as LibreOffice uses: put its two files, for example `de.aff` and `de.dic` (or `de_AT.aff` and `de_AT.dic`), in the folder `dictionaries` next to the default [database](#sessions-and-databases) (Linux: `~/.local/share/mumbling-toad/dictionaries/`), whatever `--db` says. Without them those pages aren't checked, and the log says so once per language. Support depends on the dictionary: compound words, as in German, are often reported, French takes about 600 MB of memory, and the common Italian and Portuguese dictionaries are too large: the crawl stands still for several seconds trying, then goes on without them.

Grammar isn't checked.

## How the crawler behaves

- **Scope**: links are followed only on hosts inside the [crawl scope](#crawl-scope) (the start host and its www twin by default, or the whole registered domain) and only when they pass the include/exclude patterns. Hosts outside the scope are never contacted for pages. With [JavaScript rendering](#javascript-rendering) on, the browser's own asset requests (scripts, styles, API calls, images) may go to any host; scope governs only the pages the crawl queues and fetches.
- **Redirects**: not followed by the HTTP client; each hop is a row (see [Redirects](#redirects)).
- **Meta robots**: with **Respect meta robots** on (the default), a page whose directives say `nofollow` or `none` has none of its links crawled, and a link whose `rel` contains `nofollow`, `sponsored` or `ugc` is not crawled (a URL also linked without them still is). The directives are those of `<meta name="robots">`, a meta tag named after the robots.txt User-Agent, and the `X-Robots-Tag` header (un-prefixed values, or values prefixed with that User-Agent); with [JavaScript rendering](#javascript-rendering) on, meta tags come from the rendered page. The links are still recorded in the link graph. Redirects, meta refreshes and JavaScript redirects are followed regardless, and `noindex` never changes what is crawled (it is an [indexability](#indexability-rules) reason). A start page with `nofollow` ends the crawl after that page, with a console warning saying so. Sessions saved before this option existed resume with it on.
- **Accepted responses**: HTML is parsed for links and SEO data. Images are recorded in the [Images view](#images), not as pages. Other content types (PDFs, XML, ...) are recorded as non-HTML rows without downloading the body, and without counting as errors. 4xx responses are rows too; 5xx and 429 responses are retried (429 waits for `Retry-After`, up to 60 seconds) and recorded as error rows if they keep failing.
- **Errors**: requests that still fail after Crawlee's retries count as errors and appear in the status bar and console.
- **TLS**: invalid or self-signed certificates don't stop the crawl. This keeps sites with certificate problems auditable.
- **HTTP client**: Crawlee 4's default `impit` client, which sends browser-like TLS fingerprints and headers.
- **Storage**: the request queue and results are kept in the SQLite crawl database (see [Sessions and databases](#sessions-and-databases)). Nothing is written to a `./storage` directory.
- **Pause**: pausing stops new requests from starting; requests already in flight finish. Elapsed time and pages per second exclude paused time.
- **Back and quit**: `q` returns to the URL prompt and Ctrl+C quits; either stops the crawler immediately, without waiting for in-flight requests, and saves the session. Esc at the URL prompt quits.

## Debug logging

```bash
mumbling-toad https://example.com --debug info
```

With `--debug`, crawler log messages, captured console output and crawl errors at or above the chosen level are appended to `./mumbling-toad-debug.log` in the current directory. ANSI color codes are removed. Crawlee's messages at the same level also appear in the in-app console panel.

Without `--debug`, Crawlee's own logging is turned off; crawl errors and console output still appear in the console panel.

## Development

```bash
pnpm dev          # Run from source with tsx (debug logging at "debug" level)
pnpm build        # Bundle src/bin.ts to dist/cli.js with tsup (ESM + type declarations)
pnpm start        # Run the built CLI
pnpm test         # Run the Vitest suite once
pnpm lint         # ESLint over .ts/.tsx files
pnpm exec tsc --noEmit   # Type-check
pnpm bundle       # Build the download for this machine, in release/
node scripts/smoke.mjs release/<file>   # Check a download: unpack it, crawl, install the browser, render
```

The rendering tests need the browser: `pnpm start --install-browser`.

Tests sit next to the code they cover (`*.test.ts`). They cover SEO extraction, URL handling, exports, scrollbar math, mouse parsing, console capture and debug logging. The crawl engine is tested by crawling small local sites (`src/crawler/engine*.test.ts`). To check crawling end to end, point the app at a small local site, for example one served by `python3 -m http.server`.

### Releasing

1. Set the new version in `package.json` and merge it to `main`.
2. Tag that commit `v<version>` and push the tag. The release workflow runs the tests, builds each download on a machine of its own kind, checks it, and drafts a release. Nothing is drafted if any of them fails, or if the tag and `package.json` disagree.
3. Read the draft on GitHub and publish it.

The bundled Node.js version is set in `scripts/bundle.mjs`; change it there and in `.github/workflows/` together.

### Dependency policy

pnpm 12 only runs dependency install scripts that are allowed in `pnpm-workspace.yaml`. Only `esbuild` is allowed; it downloads its native binary. `playwright` is pinned at 1.63.0.

pnpm 12 refuses packages published within its minimum release age (about a day). If an install fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, wait or choose an older version. Don't add `minimumReleaseAgeExclude` entries without reviewing the package.

## Project structure

```
.github/workflows/        Tests on all three systems; building and drafting releases
scripts/                  Building a download (bundle), checking one (smoke), its launchers
src/
├── bin.ts                Executable: sets NODE_ENV=production before React loads, then runs cli.tsx
├── cli.tsx               Parses flags, renders <App>
├── app.tsx               App state, key and mouse handling, wires the engine to the UI
├── analysis/             Post-crawl analyses: redirect chains, inlink counts
├── browser/              The browser for JavaScript rendering: whether it is there, downloading it
├── credentials/          Credentials for protected sites: format, who receives them, sending and checking
├── config/               Settings files: parse and check, read and save, choose which apply
├── constants.ts          Defaults, table column definitions, minimum terminal width
├── crawler/
│   ├── engine.ts         CrawlEngine: wraps CheerioCrawler, stats, pause/resume/abort
│   ├── page-rows.ts      Builds the stored row for each way a request can end
│   ├── page-edges.ts     Builds a page's link edges
│   ├── live-stats.ts     Statistics kept while a crawl runs
│   ├── sitemap-discovery.ts  Reads the site's XML sitemaps beside the crawl
│   ├── axe.ts            Runs axe-core in a rendered page
│   ├── renderer.ts       Headless Chromium rendering (JavaScript rendering mode)
│   ├── extractors/       Pull SEO fields, directives, links and images out of each page
│   ├── tui-logger.ts     Routes Crawlee's logs into the UI console panel
│   └── types.ts          PageData, CrawlStats, CrawlOptions, callback types
├── components/           Ink components: table, sidebar, status bar, prompt,
│                         options, page detail, console panel
├── export/               CSV, JSON, issue, broken link, redirect, Markdown, structure and link graph writers
├── spelling/             Spelling check: dictionaries, which text and words to check
├── sessions/             Session lifecycle (create, resume, restart), launch plan, list formatting
├── storage/              SQLite store: schema, sessions, pages, images, queue, write buffer
├── hooks/                Mouse events, terminal size (re-renders on resize), the UI's own clock
├── mouse-parser.ts       SGR mouse escape sequence parser
├── console-capture.ts    Captures console.* output for the console panel
├── debug-logger.ts       --debug log file writer
├── scrollbar.ts          Scrollbar geometry
├── viewer.ts             Opens a page's screenshot in the system image viewer
└── utils.ts              URL normalization and validation
```

## Known limitations

- Options can't be changed during a crawl; set them from the URL prompt (Ctrl+O) or when resuming or restarting a session (Max Pages, Concurrency and Request Delay only).
- Only one process can crawl a session at a time. Other sessions in the same database can be crawled concurrently.
- JavaScript rendering is off by default; without it, pages that build their content client-side show only the server-rendered HTML. Raw-versus-rendered comparison isn't built.
- The downloads need glibc, so they don't run on Alpine Linux. There is no Windows on ARM build.
- The downloads aren't signed (see [Installation](#installation) for the warnings that causes).
- A session's database file grows with the crawl; delete finished sessions you no longer need (`d` on the sessions screen, or `--delete-session`).
- robots.txt is fetched without ignoring TLS errors (pages are), so a host with a broken TLS certificate has no readable robots.txt and is crawled as if it allowed everything.
- Redirect chains are recorded for at most 100 hops.
- Inlink counting is one blocking database UPDATE; on a very large crawl the TUI pauses briefly while it runs.
- At most 10,000 links are kept per page, and URLs (or a `<base href>`) longer than 8,192 characters are ignored.

## License

[MIT](LICENSE). The downloads also contain other software under its own licences, listed in `THIRD-PARTY-LICENSES.txt`.
