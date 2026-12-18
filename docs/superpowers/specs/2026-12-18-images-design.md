# Images tab and image checks (design)

Roadmap item F23, without background images or rendered-size checks.

## Intent

Image URLs should not be mixed in with pages in the Pages view. Images get their own `[3] Images` view, and
the crawl records the images each page uses, so an audit can find missing alt text, missing dimensions,
broken images and heavy images.

## Goals

- Record every `<img src>` on each fetched HTML page: the image URL, its `alt` (absent and empty are told
  apart), whether it has `width` and `height` attributes, and its position.
- Fetch internal, in-scope images (status, content type, size from `Content-Length`; the body is skipped, as
  for other non-HTML responses). External images are listed but never requested: the crawl never contacts
  another host.
- Fetched images are not pages: they never get a `pages` row, never count against Max Pages, and never show
  in the Pages view.
- `[3] Images` lists one row per image URL. Enter shows the pages that use the image in the Pages view (a
  filter, shown on the tab line, cleared with `x`). `e` exports the images CSV; the `E` menu offers it too.
- Six analysis-scope issues in a new Images category, reported on the pages that use the images: missing alt
  attribute, empty alt text, alt over 100 characters, missing width or height, broken images (4xx/5xx or no
  response), images over 100 KB.

## Non-goals

- `srcset`, `<picture>` sources, CSS background images, lazy-load attributes (`data-src`).
- Rendered or intrinsic image dimensions, and "incorrectly sized" checks.
- Moving image rows out of the `pages` table of sessions crawled before this change (they stay until the
  session is re-crawled).

## Approaches

1. **Filter image rows out of `pages`.** Rejected: the Pages view seeks by `seq`, which relies on a session's
   seqs being contiguous 1..N; hiding rows breaks that (and its speed at 100k pages) or forces a renumbering.
2. **Image edges in `links` (type `image`).** Rejected: alt and dimension attributes have no columns there,
   and every inlink and link-score query would have to exclude the new type.
3. **Chosen: two new tables.** `page_images` holds the occurrences (written in the same buffered op as the
   page row, like its links); `images` holds fetched image responses. `pages` and `links` are unchanged.

## How

- Migration 5: `images (session_id, url_id, status_code, fetch_status, error_message, content_type,
  size_bytes, response_time_ms, redirect_url_id, crawled_at)`, keyed by URL; `page_images (session_id,
  page_url_id, image_url_id, alt, has_width, has_height, position)` with indexes by page and by image; and
  `queue.is_resource` with a partial index, so the request manager can serve resources once the page budget
  is spent.
- The engine queues in-scope image URLs straight into the request manager with `userData.image`, at the
  page's depth (so Max Depth never strands a page's images) and without the nofollow rules (images are not
  links). crawlee still checks robots.txt before fetching. Any response to an image request, and any
  `image/*` response, is recorded in `images` and never parsed.
- The request manager does not count resource rows against `maxFetches`.
- The Images view reads a window of image URLs in discovery order (url id), refreshed at most once a second
  during a crawl, like the Issues view.

## Left to the builder

Column widths, the Images view footer, and the issue wording.
