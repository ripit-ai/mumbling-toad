# F36: accessibility checks

Roadmap item F36. Decisions here were made by the implementer under the standing instruction "use your best judgement"; each is marked **Call**.

## Why

Accessibility problems overlap with SEO (names for links and images, language, headings) and people auditing a site are asked about both. Screaming Frog runs axe-core in its rendered pages. We have rendered pages since F34.

## Goals

- With JavaScript rendering on, a person can switch on **Accessibility checks** and get axe-core's WCAG 2.0, 2.1 and 2.2 A/AA rules and its best practices for every page.
- Without rendering, the few problems plain HTML can prove are found on every crawl.
- Problems appear where every other issue does: the Issues view, the page detail, filters, comparisons, `--fail-on` and the exports. One export lists every failing rule per page.

Not goals: AAA and experimental rules, axe's "needs review" results, checking inside iframes, interaction states (menus, dialogs), a score, a claim of WCAG conformance.

## Approaches

1. **One issue per axe rule, from a checked-in rule table (chosen).** "Elements must meet minimum color contrast: 340 pages" is what a person can act on, and everything built for issues works unchanged.
2. One issue per impact level with the rules in the detail. Small registry, but you can't filter or compare by rule.
3. A separate accessibility view and table. Most work, and splits issues over two places.

## Behaviour

**One field, two engines.** Each HTML page stores `accessibility: { engine: 'axe' | 'html', violations: [{ rule, count, samples }] }`. `html` is the static subset; when axe ran, its result replaces it. Both use axe's rule names, so a problem has one issue id (`a11y-<rule>`) whichever engine found it. Samples are up to 3 pieces of HTML, 150 characters each.

**Static subset** (every crawl): `html-has-lang`, `link-name`, `button-name`, `label`, `select-name`. It reports only what markup proves: an element with any possible name (text, `aria-label`, `aria-labelledby`, `title`, `alt`, SVG `<title>`, `placeholder` for text fields) passes, and elements in `hidden`, `aria-hidden="true"` or inline `display:none` are skipped. Missing `alt` is already an Images issue, so the static subset leaves it out.

**axe rules:** enabled rules tagged WCAG A/AA or best practice, plus `target-size` (WCAG 2.2 AA, which axe leaves off by default). Left out because the crawler already reports the same thing: `document-title`, `page-has-heading-one`. Left out because frames aren't checked: `frame-tested`.

**Registry.** Category Accessibility. Title, description and link are axe's own wording. WCAG rules are `issue`, best practices `opportunity`. Priority comes from axe's impact: critical high, serious medium, moderate and minor low; best practices are always low. **Call:** `issue` means `--fail-on` counts them, as it does missing `alt`; a pipeline may therefore fail on a page it passed before.

The rule table is a JSON file generated from axe-core, and a test fails when the installed axe-core disagrees, so axe itself is loaded only when a crawl uses it.

**Running axe.** New option `accessibility` (default off: it costs time on every page). It needs rendering: in Options the field sits in Browser and is locked while rendering is off; a config file that sets it without `renderJs` works and logs a warning that only the HTML checks run. axe runs in an isolated JavaScript world, so the page's scripts can't see or break it, and a page's CSP or AMD loader doesn't matter. It runs after the HTML was read and the screenshot taken, with its own 30 s limit. **If it fails or runs out of time the page is kept** with the static result, and the log says so.

**Comparing.** A rule isn't "new" when the baseline couldn't have found it (crawled before this version, or axe rule without axe), nor "fixed" when the current crawl couldn't (axe was off).

**Showing.** Page detail: a section **Accessibility** with the engine and each failing rule with its count and samples. `E` menu and `--export accessibility`: `-accessibility.csv` with `url, rule, impact, wcag, problem, elements, sample, engine, help`.

## Left to the builder

Names of helpers, layout of the detail section.
