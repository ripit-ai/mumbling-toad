/**
 * Extractor pipeline: small extractors, each returning only its own keys.
 */

import type { CheerioAPI } from 'cheerio';
import { NO_AUDIT_FIELDS, type AuditFields } from '../types.js';
import { titleExtractor } from './title.js';
import { metaDescriptionExtractor } from './meta-description.js';
import { headingsExtractor } from './headings.js';
import { wordCountExtractor } from './word-count.js';
import { canonicalExtractor } from './canonical.js';
import { directivesExtractor } from './directives.js';
import { metaRefreshExtractor } from './meta-refresh.js';
import { securityExtractor } from './security.js';
import { contentExtractor } from './content.js';
import { socialExtractor } from './social.js';
import { uncrawlableExtractor } from './uncrawlable.js';
import { hreflangExtractor } from './hreflang.js';
import { structuredExtractor } from './structured.js';
import { accessibilityExtractor } from './accessibility.js';

export interface ExtractContext {
  $: CheerioAPI;
  response: Response;
  url: string;
  finalUrl: string;
  /** The crawl's robots.txt User-Agent token: meta tags named after it count as robots meta. */
  robotsToken?: string;
}

export interface Extractor<T extends object> {
  id: string;
  extract(ctx: ExtractContext): T;
}

export type ExtractedFields = BaseFields & Required<{ [K in keyof AuditFields]: AuditFields[K] }>;

interface BaseFields {
  title: string;
  metaDescription: string;
  h1: string;
  wordCount: number;
  canonical: string;
  metaRobots: string;
  xRobotsTag: string;
  /** Absolute target of `<meta http-equiv="refresh" content="N; url=...">`, or null. */
  metaRefreshUrl: string | null;
}

export const EXTRACTORS: readonly Extractor<Partial<ExtractedFields>>[] = [
  titleExtractor,
  metaDescriptionExtractor,
  headingsExtractor,
  wordCountExtractor,
  canonicalExtractor,
  directivesExtractor,
  metaRefreshExtractor,
  securityExtractor,
  contentExtractor,
  socialExtractor,
  uncrawlableExtractor,
  hreflangExtractor,
  structuredExtractor,
  accessibilityExtractor,
];

const DEFAULTS: ExtractedFields = {
  title: '',
  metaDescription: '',
  h1: '',
  wordCount: 0,
  canonical: '',
  metaRobots: '',
  xRobotsTag: '',
  metaRefreshUrl: null,
  ...NO_AUDIT_FIELDS,
};

export function runExtractors(
  ctx: ExtractContext,
  extractors: readonly Extractor<object>[] = EXTRACTORS
): ExtractedFields {
  const fields: ExtractedFields = { ...DEFAULTS };
  for (const extractor of extractors) {
    Object.assign(fields, extractor.extract(ctx));
  }
  return fields;
}

/** Content type from response headers, defaulting to text/html. */
export function getContentType(response: Response): string {
  return response.headers.get('content-type') || 'text/html';
}
