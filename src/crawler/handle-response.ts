/**
 * What the request handler does with a response (spec 5.7). Pure: no crawler, store or timers.
 */

import { resolveHttpUrl } from '../utils.js';
import { isHtmlType, ORIGINAL_CONTENT_TYPE_HEADER } from './http-client.js';

export type ResponseDecision =
  | { kind: 'redirect'; status: number; target: string | null; error?: 'invalid Location header' }
  | { kind: 'retry'; waitMs: number }
  | { kind: 'error-row'; status: number }
  | { kind: 'non-html'; status: number; contentType: string }
  | { kind: 'html'; status: number };

/** Longest wait honored from a 429's Retry-After. */
export const MAX_RETRY_AFTER_MS = 60_000;
/** Wait on a 429 without a usable Retry-After. */
export const DEFAULT_429_WAIT_MS = 10_000;

/** Retry-After in ms (seconds form only; HTTP-date and junk give the default), capped. */
function retryAfterMs(value: string | null): number {
  if (value === null || !/^\s*\d+\s*$/.test(value)) return DEFAULT_429_WAIT_MS;
  return Math.min(Number(value) * 1000, MAX_RETRY_AFTER_MS);
}

export function decideResponse(input: {
  status: number;
  headers: Headers;
  url: string;
  retryCount: number;
  maxRetries: number;
}): ResponseDecision {
  const { status, headers, url, retryCount, maxRetries } = input;

  if (status >= 300 && status < 400) {
    const location = headers.get('location')?.trim() ?? '';
    const target = location ? resolveHttpUrl(location, url) : null;
    if (target) return { kind: 'redirect', status, target };
    // Empty, malformed, or not http(s) (javascript:, mailto:, ...).
    return { kind: 'redirect', status, target: null, error: 'invalid Location header' };
  }

  if (status === 429 || status >= 500) {
    if (retryCount < maxRetries) {
      return { kind: 'retry', waitMs: status === 429 ? retryAfterMs(headers.get('retry-after')) : 0 };
    }
    return { kind: 'error-row', status };
  }

  const contentType = headers.get(ORIGINAL_CONTENT_TYPE_HEADER) ?? headers.get('content-type') ?? '';
  if (!isHtmlType(contentType)) return { kind: 'non-html', status, contentType };
  return { kind: 'html', status };
}
