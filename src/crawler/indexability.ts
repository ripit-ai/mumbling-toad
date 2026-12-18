/**
 * Multi-reason indexability derivation.
 */

import type { ExtractedFields } from './extractors/index.js';
import type { FetchStatus } from './types.js';
import { parseRobotsDirectives } from './robots-directives.js';

export interface IndexabilityInput {
  fields: Pick<ExtractedFields, 'canonical' | 'metaRobots' | 'xRobotsTag'>;
  statusCode: number | null;
  fetchStatus: FetchStatus;
  finalUrl: string;
  /** The crawl's robots.txt User-Agent token: X-Robots-Tag values prefixed with it apply. */
  robotsToken: string;
}

export function deriveIndexability(input: IndexabilityInput): { isIndexable: boolean; reasons: string[] } {
  const { fields, statusCode, fetchStatus, finalUrl, robotsToken } = input;
  const reasons: string[] = [];

  if (parseRobotsDirectives(fields.metaRobots, '', robotsToken).noindex) reasons.push('noindex meta tag');
  if (parseRobotsDirectives('', fields.xRobotsTag, robotsToken).noindex) reasons.push('X-Robots-Tag noindex');
  if (fields.canonical && normalizeUrl(fields.canonical, finalUrl) !== normalizeUrl(finalUrl)) {
    reasons.push('canonical mismatch');
  }
  if (statusCode !== null && statusCode >= 400) reasons.push(`HTTP ${statusCode}`);
  if (fetchStatus === 'redirect') reasons.push('redirect');
  if (fetchStatus === 'blocked-robots') reasons.push('blocked by robots.txt');
  if (fetchStatus === 'non-html') reasons.push('non-HTML content');
  if (fetchStatus === 'network-error') reasons.push('no response');
  if (fetchStatus === 'render-error') reasons.push('render failed');

  return { isIndexable: reasons.length === 0, reasons };
}

/** Normalize URL for comparison (remove fragments, trailing slashes). */
function normalizeUrl(url: string, baseUrl?: string): string {
  try {
    const parsed = new URL(url, baseUrl);
    parsed.hash = '';
    let normalized = parsed.href;
    if (normalized.endsWith('/') && parsed.pathname !== '/') {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  } catch {
    return url;
  }
}
