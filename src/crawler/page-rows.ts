/** The rows a crawl stores: one builder per way a request can end. */
import type { ImageResource } from '../storage/images.js';
import { canonicalizeUrl } from '../utils.js';
import type { ExtractedFields } from './extractors/index.js';
import { deriveIndexability } from './indexability.js';
import type { PageRedirect } from './page-edges.js';
import { parseDirectives } from './robots-directives.js';
import { NO_AUDIT_FIELDS, type NewPage } from './types.js';

/** The row fields every response shares. */
export type RowBase = Pick<NewPage, 'url' | 'finalUrl' | 'statusCode' | 'errorMessage' | 'responseTimeMs' | 'ttfbMs' | 'htmlBytes' | 'crawlDepth' |
  'redirectUrl' | 'redirectType' | 'outlinksCount' | 'crawledAt' | 'contentType'>;

/** The fields of a row whose page was not parsed. */
const NOT_EXTRACTED = {
  title: '',
  metaDescription: '',
  h1: '',
  wordCount: 0,
  canonical: '',
  metaRobots: '',
  xRobotsTag: '',
  screenshotPath: null,
  custom: null,
  ...NO_AUDIT_FIELDS,
} satisfies Partial<NewPage>;

/** The base of a row for a URL that gave no response. */
function noResponse(url: string, finalUrl: string, crawlDepth: number): RowBase {
  return {
    url,
    finalUrl,
    statusCode: null,
    errorMessage: null,
    contentType: '',
    responseTimeMs: 0,
    ttfbMs: null,
    htmlBytes: null,
    crawlDepth,
    redirectUrl: null,
    redirectType: null,
    outlinksCount: null,
    crawledAt: Date.now(),
  };
}

/** The row of a parsed HTML page. `renderFailure`: why its raw HTML was read instead of the rendered page. */
export function htmlPage(input: {
  base: RowBase & { statusCode: number };
  fields: Omit<ExtractedFields, 'metaRefreshUrl'>;
  redirect: PageRedirect | null;
  renderFailure: string | null;
  outlinksCount: number;
  screenshotPath: string | null;
  custom: NewPage['custom'];
  robotsToken: string;
}): NewPage {
  const { base, fields, redirect, renderFailure, outlinksCount, screenshotPath, custom, robotsToken } = input;
  // A failed render is 'render-error' whatever the status: a 4xx/5xx page whose render failed keeps its
  // real statusCode but is counted as a render error, not an HTTP error (spec: Failures).
  const fetchStatus = renderFailure !== null ? 'render-error' : base.statusCode >= 400 ? 'http-error' : 'ok';
  const { isIndexable, reasons } = deriveIndexability({
    fields, statusCode: base.statusCode, fetchStatus, finalUrl: base.finalUrl, robotsToken,
  });
  return {
    ...base,
    ...fields,
    ...(redirect ? { redirectUrl: redirect.url, redirectType: redirect.type } : {}),
    ...(renderFailure !== null ? { errorMessage: `render failed: ${renderFailure}` } : {}),
    outlinksCount,
    fetchStatus,
    isIndexable,
    indexabilityReasons: reasons,
    screenshotPath,
    custom,
  };
}

/**
 * A row with no extracted fields: redirects, error responses not parsed, non-HTML. `headers`, given for
 * 2xx non-HTML rows only, supplies the X-Robots-Tag and its directives; other rows get none.
 */
export function fieldlessPage(
  base: RowBase,
  fetchStatus: 'redirect' | 'http-error' | 'non-html' | 'network-error',
  robotsToken: string,
  headers?: Headers,
): NewPage {
  const xRobotsTag = headers ? (headers.get('x-robots-tag') || '').toLowerCase() : '';
  const { isIndexable, reasons } = deriveIndexability({
    fields: { canonical: '', metaRobots: '', xRobotsTag },
    robotsToken,
    statusCode: base.statusCode,
    fetchStatus,
    finalUrl: base.finalUrl,
  });
  return {
    ...base,
    ...NOT_EXTRACTED,
    fetchStatus,
    xRobotsTag,
    isIndexable,
    indexabilityReasons: reasons,
    ...(headers ? { directives: parseDirectives({ metaRobots: '', xRobotsTag, token: robotsToken }) } : {}),
  };
}

/** The row of a request that got no response, after its last retry. */
export function failedPage(
  request: { url: string; loadedUrl?: string; crawlDepth?: number },
  errorMessage: string,
  robotsToken: string,
): NewPage {
  const base = noResponse(canonicalizeUrl(request.url), canonicalizeUrl(request.loadedUrl || request.url), request.crawlDepth ?? 0);
  return fieldlessPage({ ...base, errorMessage }, 'network-error', robotsToken);
}

/** The row of a URL that robots.txt disallowed: never requested, so no status and an unknown depth. */
export function blockedByRobotsPage(rawUrl: string): NewPage {
  const url = canonicalizeUrl(rawUrl);
  return {
    ...noResponse(url, url, -1),
    ...NOT_EXTRACTED,
    fetchStatus: 'blocked-robots',
    isIndexable: false,
    indexabilityReasons: ['blocked by robots.txt'],
  };
}

/** An image row's fields before its response is known. */
export function imageBase(rawUrl: string): ImageResource {
  return {
    url: canonicalizeUrl(rawUrl),
    statusCode: null,
    fetchStatus: 'network-error',
    errorMessage: null,
    contentType: '',
    sizeBytes: null,
    responseTimeMs: 0,
    redirectUrl: null,
    crawledAt: Date.now(),
  };
}
