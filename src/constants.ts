import packageJson from "../package.json" with { type: "json" };
import type { CrawlOptions } from "./crawler/types.js";

/** Application name */
export const APP_NAME = "MumblingToad SEO Crawler";

/** Application version, from package.json (the build copies it in) */
export const APP_VERSION: string = packageJson.version;

/** Minimum terminal width required for the TUI (in columns) */
export const MIN_TERMINAL_WIDTH = 100;

/** A User-Agent preset: the header string sent, and the token used to match robots.txt groups. */
export interface UaPreset {
  id: string;
  label: string;
  userAgent: string;
  robotsUserAgent: string;
}

/**
 * User-Agent presets, cycled with ←/→ in Options. robots-parser matches only the first product token of
 * a UA string (`mozilla` for the browser-style ones), so each preset carries its own robots.txt token.
 */
export const UA_PRESETS: readonly UaPreset[] = [
  {
    id: "mumblingtoad",
    label: "MumblingToad",
    userAgent: "MumblingToad SEO Crawler/1.0",
    robotsUserAgent: "MumblingToad",
  },
  {
    id: "googlebot-smartphone",
    label: "Googlebot Smartphone",
    userAgent:
      "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    robotsUserAgent: "Googlebot",
  },
  {
    id: "googlebot-desktop",
    label: "Googlebot Desktop",
    userAgent:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/142.0.0.0 Safari/537.36",
    robotsUserAgent: "Googlebot",
  },
  {
    id: "bingbot",
    label: "Bingbot",
    userAgent:
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/142.0.0.0 Safari/537.36",
    robotsUserAgent: "bingbot",
  },
  {
    id: "chrome-desktop",
    label: "Chrome Desktop",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    robotsUserAgent: "*",
  },
];

/** Default crawl configuration options */
export const DEFAULT_CRAWL_OPTIONS: CrawlOptions = {
  maxConcurrency: 5,
  requestDelayMs: 200,
  maxPages: 10000,
  maxDepth: 10,
  respectRobotsTxt: true,
  respectMetaRobots: true,
  readSitemaps: true,
  autoThrottle: true,
  crawlSitemapUrls: true,
  renderJs: false,
  blockAssets: false,
  renderWaitMs: 5000,
  screenshots: "off",
  accessibility: false,
  spelling: false,
  spellingIgnore: [],
  viewport: { preset: "medium-desktop", width: 1366, height: 768 },
  userAgent: "MumblingToad SEO Crawler/1.0",
  robotsUserAgent: "MumblingToad",
  include: [],
  exclude: [],
  customSearch: [],
  customExtraction: [],
  auth: null,
  crawlScope: "subdomain",
};

/**
 * Column definition for the results table.
 * Each column specifies: key (field in PageData), label (header text), minWidth (in chars), priority (for visibility order)
 * Priority order determines which columns are shown first when terminal width is limited.
 */
export interface ColumnDefinition {
  key: string;
  label: string;
  minWidth: number;
  priority: number;
}

/** Table column definitions (16 columns, ordered by priority for horizontal scrolling) */
export const COLUMN_DEFINITIONS: ColumnDefinition[] = [
  { key: "url", label: "URL", minWidth: 35, priority: 1 },
  { key: "statusCode", label: "Status", minWidth: 8, priority: 2 },
  { key: "title", label: "Title", minWidth: 25, priority: 3 },
  { key: "isIndexable", label: "Indexable", minWidth: 11, priority: 4 },
  { key: "redirectUrl", label: "Redirect To", minWidth: 20, priority: 5 },
  { key: "canonical", label: "Canonical", minWidth: 20, priority: 6 },
  { key: "responseTimeMs", label: "Time (ms)", minWidth: 11, priority: 7 },
  { key: "h1", label: "H1", minWidth: 20, priority: 8 },
  { key: "wordCount", label: "Words", minWidth: 9, priority: 9 },
  { key: "metaDescription", label: "Meta Desc", minWidth: 20, priority: 10 },
  { key: "contentType", label: "Content Type", minWidth: 14, priority: 11 },
  { key: "crawlDepth", label: "Depth", minWidth: 7, priority: 12 },
  { key: "inlinksCount", label: "Inlinks", minWidth: 9, priority: 13 },
  { key: "linkScore", label: "Score", minWidth: 8, priority: 14 },
  { key: "inSitemap", label: "Sitemap", minWidth: 10, priority: 15 },
  { key: "htmlBytes", label: "HTML Size", minWidth: 11, priority: 16 },
];
