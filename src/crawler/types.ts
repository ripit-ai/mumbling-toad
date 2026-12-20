/**
 * Shared TypeScript types for the SEO crawler TUI application.
 */

import type { AuthSetting } from '../credentials/spec.js';

/** Lifecycle status of a persisted crawl session. */
export type SessionStatus = 'running' | 'paused' | 'interrupted' | 'stopped' | 'finished';

/**
 * Real-time crawl statistics tracking the overall crawl progress.
 */
export interface CrawlStats {
  /** Fetched page rows (every row where a request was made; robots-blocked rows excluded) */
  pagesCrawled: number;

  /** Number of pages waiting in the crawl queue */
  pagesInQueue: number;

  /** Total number of crawl errors encountered */
  errors: number;

  /** Number of URLs skipped because robots.txt disallowed them */
  blockedByRobots: number;

  /** Timestamp when crawl started (milliseconds since epoch) */
  startTime: number;

  /**
   * When the run's clock stopped (milliseconds since epoch), or 0 while it runs. Set when a run ends, and in
   * snapshots taken while paused, so elapsed time is `(endTime || now) - startTime - pausedDurationMs`.
   * Stats saved before this field existed lack it.
   */
  endTime: number;

  /** Total unique URLs discovered during crawl */
  uniqueUrlsFound: number;

  /** Count of pages marked as indexable */
  indexableCount: number;

  /** Count of pages marked as non-indexable */
  nonIndexableCount: number;

  /** Distribution of HTTP status codes by category (e.g., {"2xx": 45, "3xx": 2, "4xx": 1, "5xx": 0}) */
  statusCodes: Record<string, number>;

  /** Distribution of content types (e.g., {"text/html": 45, "application/pdf": 2}) */
  contentTypes: Record<string, number>;

  /** Fetched pages by crawl depth (see `depthKey`), e.g. {"0": 1, "1": 12}. Stats saved before this existed lack it. */
  depths?: Record<string, number>;

  /** Sum of all responseTimeMs values for crawled pages */
  totalResponseTimeMs: number;

  /** Total time spent paused in milliseconds (used to freeze elapsed/pages-per-second while paused) */
  pausedDurationMs: number;

  /** While auto throttle has slowed the crawl: its current pace. Null or absent otherwise. */
  throttle?: { concurrency: number; delayMs: number } | null;
}

/** Screenshot capture mode for rendered pages. */
export type ScreenshotMode = 'off' | 'viewport' | 'full-page';

export type ViewportPreset =
  | 'large-desktop'
  | 'medium-desktop'
  | 'small-desktop'
  | 'large-mobile'
  | 'small-mobile'
  | 'custom';

export interface Viewport {
  preset: ViewportPreset;
  width: number;
  height: number;
}

/**
 * Configuration options for a crawl session.
 */
export interface CrawlOptions {
  /** Maximum number of concurrent requests (default: 5) */
  maxConcurrency: number;

  /** Delay between requests in milliseconds (default: 200) */
  requestDelayMs: number;

  /** Maximum number of pages to crawl (default: 1000) */
  maxPages: number;

  /** Maximum depth to follow links (default: 10) */
  maxDepth: number;

  /** Whether to respect robots.txt file (default: true) */
  respectRobotsTxt: boolean;

  /** Whether to honour meta robots / X-Robots-Tag nofollow and rel=nofollow links when queueing (default: true) */
  respectMetaRobots: boolean;

  /** Read the site's XML sitemaps (robots.txt Sitemap lines, else /sitemap.xml) and compare them with the crawl (default: true) */
  readSitemaps: boolean;

  /** Crawl the in-scope URLs the sitemaps list, after the linked pages (default: true) */
  crawlSitemapUrls: boolean;

  /** Whether to render JavaScript (default: false) */
  renderJs: boolean;

  /** Slow down when the server answers 429/503 or stops answering, and speed back up after (default: true). */
  autoThrottle: boolean;

  /** Block images, fonts and media in the browser (default: false) */
  blockAssets: boolean;

  /**
   * Cap, after load, on waiting for the network to be idle, in ms, 0-60000 (default: 5000).
   * 0 reads the page at load.
   */
  renderWaitMs: number;

  /** Screenshot capture mode (default: 'off') */
  screenshots: ScreenshotMode;

  /** Run axe-core's accessibility rules in rendered pages; needs renderJs (default: false) */
  accessibility: boolean;

  /** Look for spelling mistakes in each page's text (default: false) */
  spelling: boolean;

  /** Words the spell check accepts, in any case; at most 1,000 entries */
  spellingIgnore: string[];

  /** Browser viewport (default: medium desktop 1366x768) */
  viewport: Viewport;

  /** User-Agent header value (default: "MumblingToad SEO Crawler/1.0") */
  userAgent: string;

  /** Token matched against robots.txt `User-agent` groups (default: "MumblingToad") */
  robotsUserAgent: string;

  /** Regex sources (case-insensitive); when non-empty, only matching URLs are crawled (never the start URL) */
  include: string[];

  /** Regex sources (case-insensitive); matching URLs are skipped (never the start URL) */
  exclude: string[];

  /**
   * Which hosts the crawl may request (default: 'subdomain'). 'subdomain': the start host and its www twin.
   * 'domain': every host under the start host's registered domain (the start host alone when it has none).
   */
  crawlScope: CrawlScope;

  /** Custom search rules, one line each (see crawler/custom-rules.ts); at most 20 */
  customSearch: string[];

  /** Custom extraction rules, one line each (see crawler/custom-rules.ts); at most 20 */
  customExtraction: string[];

  /**
   * Credentials for sites that need them, as written by the person: references and paths, which are read when a
   * crawl starts (default: null)
   */
  auth: AuthSetting | null;
}

/** The crawl boundary: see CrawlOptions.crawlScope. */
export type CrawlScope = 'subdomain' | 'domain';

/**
 * Callback fired periodically with updated crawl statistics.
 */
export type OnStatsUpdate = (stats: CrawlStats) => void;

/**
 * Callback fired when the crawl completes (either finished or stopped).
 */
export type OnCrawlComplete = (stats: CrawlStats) => void;

/**
 * Callback fired when a crawl error occurs.
 */
export type OnCrawlError = (error: Error, url?: string) => void;

export type FetchStatus = 'ok' | 'redirect' | 'http-error' | 'network-error' | 'blocked-robots' | 'non-html' | 'render-error';
export type RedirectType = '301' | '302' | '303' | '307' | '308' | 'meta-refresh' | 'javascript';

/** The robots directives of one user-agent group. */
export interface DirectiveSet {
  noindex: boolean;
  nofollow: boolean;
  none: boolean;
  noarchive: boolean;
  nosnippet: boolean;
  noimageindex: boolean;
  notranslate: boolean;
  maxSnippet: number | null;
  maxImagePreview: string | null;
  maxVideoPreview: number | null;
  unavailableAfter: string | null;
}

/** Directives stored for a page: the generic set plus the googlebot and bingbot sets, when present. */
export interface StoredDirectives {
  all: DirectiveSet;
  googlebot?: DirectiveSet;
  bingbot?: DirectiveSet;
}

export interface SecurityHeaders {
  hsts: boolean;
  csp: boolean;
  xContentTypeOptions: boolean;
  xFrameOptions: boolean;
  referrerPolicy: boolean;
}

export interface MixedContent {
  count: number;
  urls: string[];
}

/** Fields the audit checks read; null when not extracted (non-HTML rows, rows from older databases). */
/** Open Graph and X (Twitter) Card tags; '' when a tag is absent. */
export interface SocialTags {
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  ogUrl: string;
  ogType: string;
  twitterCard: string;
  twitterTitle: string;
  twitterDescription: string;
  twitterImage: string;
}

/** One hreflang alternate: the code as written (trimmed), the resolved URL, and where it was declared. */
export interface HreflangEntry {
  code: string;
  url: string;
  source: 'html' | 'header';
}

/** JSON-LD and Microdata found on a page. */
export interface StructuredData {
  /** Unique @type / itemtype names, first seen first (at most 50). */
  types: string[];
  jsonLdBlocks: number;
  /** `block N: …` per failing or typeless block (at most 5). */
  errors: string[];
  /** Microdata items (`[itemscope][itemtype]`). */
  microdata: number;
}

/** Link-like elements a crawler can't follow: how many, and the first few as (cut) outer HTML. */
export interface UncrawlableLinks {
  count: number;
  samples: string[];
}

/** A word no dictionary has, how often the page uses it, and a likely correction. */
export interface SpellingWord {
  word: string;
  count: number;
  suggestion: string | null;
}

export interface SpellingResult {
  /** The language checked against (its primary code). */
  language: string;
  /** Different unknown words; `words` holds the first 50. */
  total: number;
  words: SpellingWord[];
  /** Why the page was not checked: no dictionary for its language, or text in another language than it says. */
  skipped?: 'no-dictionary' | 'other-language';
}

/** One accessibility rule the page breaks (axe-core's rule name): how many elements, and the first few as (cut) HTML. */
export interface AccessibilityViolation {
  rule: string;
  count: number;
  samples: string[];
}

/** `axe`: axe-core ran in the rendered page. `html`: only the few rules that plain HTML can prove. */
export interface AccessibilityResult {
  engine: 'axe' | 'html';
  violations: AccessibilityViolation[];
}

export interface AuditFields {
  titleCount: number | null;
  metaDescriptionCount: number | null;
  h1Count: number | null;
  h1Second: string | null;
  h2Count: number | null;
  h2: string | null;
  firstHeadingLevel: number | null;
  titleOutsideHead: boolean | null;
  metaDescriptionOutsideHead: boolean | null;
  canonicalOutsideHead: boolean | null;
  canonicals: string[] | null;
  canonicalHeader: string | null;
  directives: StoredDirectives | null;
  security: SecurityHeaders | null;
  mixedContent: MixedContent | null;
  insecureFormCount: number | null;
  unsafeBlankCount: number | null;
  protocolRelativeCount: number | null;
  /** MD5 of the page's content text (body without nav, footer and non-text elements); null when empty. */
  contentHash: string | null;
  /** MinHash signature of the content text (see crawler/minhash.ts), 256 bytes; null under 3 words. */
  contentMinhash: Uint8Array | null;
  loremIpsum: boolean | null;
  social: SocialTags | null;
  uncrawlableLinks: UncrawlableLinks | null;
  hreflang: HreflangEntry[] | null;
  structured: StructuredData | null;
  accessibility: AccessibilityResult | null;
  /** Null when spelling wasn't checked: the option was off, or the page didn't load. */
  spelling: SpellingResult | null;
}

export const NO_AUDIT_FIELDS: AuditFields = {
  titleCount: null,
  metaDescriptionCount: null,
  h1Count: null,
  h1Second: null,
  h2Count: null,
  h2: null,
  firstHeadingLevel: null,
  titleOutsideHead: null,
  metaDescriptionOutsideHead: null,
  canonicalOutsideHead: null,
  canonicals: null,
  canonicalHeader: null,
  directives: null,
  security: null,
  mixedContent: null,
  insecureFormCount: null,
  unsafeBlankCount: null,
  protocolRelativeCount: null,
  contentHash: null,
  contentMinhash: null,
  loremIpsum: null,
  social: null,
  uncrawlableLinks: null,
  hreflang: null,
  structured: null,
  accessibility: null,
  spelling: null,
};

/** A persisted crawled page (SQLite-backed). */
export interface PageData extends AuditFields {
  seq: number;
  url: string;
  finalUrl: string;
  statusCode: number | null;
  fetchStatus: FetchStatus;
  errorMessage: string | null;
  contentType: string;
  /** Request sent to the end of the download (to the headers when no body is read); 0 without a response. */
  responseTimeMs: number;
  /** Request sent to response headers; null without a response, or for a page crawled before it was recorded. */
  ttfbMs: number | null;
  /** Uncompressed bytes of HTML the server sent (not the rendered page); null when none was downloaded. */
  htmlBytes: number | null;
  crawlDepth: number;
  title: string;
  metaDescription: string;
  h1: string;
  wordCount: number;
  canonical: string;
  metaRobots: string;
  xRobotsTag: string;
  isIndexable: boolean;
  indexabilityReasons: string[];
  redirectUrl: string | null;
  redirectType: RedirectType | null;
  inlinksCount: number | null;
  uniqueInlinksCount: number | null;
  outlinksCount: number | null;
  crawledAt: number;
  /** PNG path relative to the database's folder; null when no screenshot was taken. */
  screenshotPath: string | null;
  /** Written by the link analysis, never by a crawl; null until the first analysis. */
  linkScore: number | null;
  /** Sitemaps that list the page (0: none, or no sitemap read). */
  inSitemap: number;
  /** Custom search counts and extraction values by rule name; null without rules or for non-HTML rows. */
  custom: Record<string, string | number> | null;
}

export type NewPage = Omit<PageData, 'seq' | 'inlinksCount' | 'uniqueInlinksCount' | 'linkScore' | 'inSitemap'>;
