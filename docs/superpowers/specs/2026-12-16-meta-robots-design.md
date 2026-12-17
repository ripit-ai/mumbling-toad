# Respect meta robots

Short design (small change). Requested by the user 2026-12-16 as a Tier 0 addition; details are my calls
(the user asked me to proceed on my own judgement), each marked.

## Intent

The crawler already honours robots.txt. Sites also say "don't follow my links" in the page itself: a robots
meta tag, an `X-Robots-Tag` header, or `rel="nofollow"` on a link. A polite crawler, and one that audits what
search engines will discover, should honour those too. *(User: a new setting, on top of the robots.txt one.)*

## Goals, non-goals

- Goal: a new setting, "Respect meta robots", default on, separate from "Respect robots.txt" *(user)*.
- Goal: when on, a page whose directives say `nofollow` (or `none`) has none of its links queued, and a link
  with `rel` containing `nofollow` is never queued. Links are still recorded as edges, with their `nofollow`
  flag as today.
- Non-goal: `noindex` changing what is crawled. It already shows as an indexability reason; Screaming Frog's
  "respect noindex" only hides pages from reports. *(My call.)*
- Non-goal: `nofollow` stopping redirects, meta refreshes or JavaScript redirects. Those are redirects, not
  links. *(My call, matching how search engines treat them.)*
- Non-goal: `noarchive`, `nosnippet`, `max-*`, `unavailable_after`.

## Approaches

1. **Decide in the engine, from the extracted directives (chosen).** The directives extractor already reads
   `meta[name=robots]` and `X-Robots-Tag`. Add a pure `robotsDirectives(...)` that returns
   `{ nofollow, noindex }` for our robots User-Agent token, and filter the links the engine queues.
2. Filter inside `extractLinks`. Rejected: the edges must still be recorded; only queueing changes.

## Decisions

- **Option:** `CrawlOptions.respectMetaRobots: boolean`, default `true`, in the Options screen's Requests
  section directly after "Respect robots.txt", label "Respect meta robots". Locked once a crawl starts, like
  every non-runtime option. Older sessions read the default (`true`) through the defaults merge. *(My call:
  their resume then honours meta nofollow, which is the polite behaviour.)*
- **Which directives apply** *(my calls, following Google's documented rules)*:
  - Meta tags named `robots`, or named the crawl's robots.txt User-Agent token (case-insensitive, e.g.
    `<meta name="mumblingtoad" content="nofollow">`). All matching tags combine.
  - `X-Robots-Tag` values (repeated headers are joined with `, `). A value prefixed `<token>:` applies only to
    that crawler: it applies when the token is ours, and an un-prefixed value applies to everyone. Prefixes
    and directives are matched case-insensitively.
  - `nofollow` or `none` → page nofollow. `noindex` or `none` → noindex (reported only).
- **Link-level nofollow:** a hyperlink whose `rel` contains `nofollow` is not queued. *(My call: Screaming
  Frog doesn't follow nofollow links by default.)* `rel="sponsored"` and `rel="ugc"` are treated the same,
  as Google treats them as nofollow hints. *(My call.)*
- **JavaScript rendering:** with rendering on, the rendered DOM's meta tags are used (as for every other
  field); `X-Robots-Tag` comes from the HTTP response.
- **Which meta tags are stored:** the directives extractor gets the robots User-Agent token through its context
  and stores, in `metaRobots`, the contents of `meta[name=robots]` and of `meta[name=<token>]`, joined with
  `, `. *(My call: the field then shows the directives that apply to this crawler.)*
- **Indexability:** unchanged, except that `deriveIndexability`'s noindex check should use the same parser so
  a `googlebot:`-only `X-Robots-Tag` noindex no longer marks the page non-indexable for us, and a
  UA-specific meta noindex does. *(My call: one rule for both.)*
- **Start URL:** the start page's own links follow the same rule. A start page with meta nofollow ends the
  crawl after that page, with a console note saying so. *(My call: silent would look like a bug.)*
- **Docs:** README options table and "How the crawler behaves" (a Meta robots bullet); roadmap: F1's row gains
  "meta robots", or a new F1a row marked done.

## Testing

- Unit tests for `robotsDirectives`: robots meta nofollow; `none`; UA-token meta; another bot's meta ignored;
  X-Robots-Tag plain, prefixed with our token, prefixed with another bot's token, mixed comma lists, case.
- Engine tests: page with meta nofollow → its links recorded but not crawled; same with the option off →
  crawled; `rel="nofollow"`, `sponsored`, `ugc` links not crawled, plain links crawled; `X-Robots-Tag:
  nofollow` honoured; meta refresh on a nofollow page still followed.
- Indexability: the UA-scoped cases above.
