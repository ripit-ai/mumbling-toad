import type { MixedContent, SecurityHeaders } from '../types.js';
import type { Extractor } from './index.js';

/** Storage bound on the mixed-content URLs kept per page; not an issue threshold. */
export const MIXED_CONTENT_SAMPLE = 20;

const MAX_MIXED_URL = 2048;

const RESOURCES: readonly (readonly [selector: string, attr: string])[] = [
  ['img[src]', 'src'],
  ['script[src]', 'src'],
  ['link[rel~=stylesheet i][href]', 'href'],
  ['iframe[src]', 'src'],
  ['video[src]', 'src'],
  ['audio[src]', 'src'],
  ['source[src]', 'src'],
];

function resolve(raw: string, base: string): URL | null {
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

export const securityExtractor: Extractor<{
  security: SecurityHeaders;
  mixedContent: MixedContent;
  insecureFormCount: number;
  unsafeBlankCount: number;
  protocolRelativeCount: number;
}> = {
  id: 'security',
  extract: ({ $, response, finalUrl }) => {
    const has = (name: string) => response.headers.has(name);
    const security: SecurityHeaders = {
      hsts: has('strict-transport-security'),
      csp: has('content-security-policy'),
      xContentTypeOptions: has('x-content-type-options'),
      xFrameOptions: has('x-frame-options'),
      referrerPolicy: has('referrer-policy'),
    };

    const isHttps = resolve(finalUrl, finalUrl)?.protocol === 'https:';
    const mixedContent: MixedContent = { count: 0, urls: [] };
    let protocolRelativeCount = 0;
    for (const [selector, attr] of RESOURCES) {
      for (const el of $(selector).toArray()) {
        const raw = ($(el).attr(attr) ?? '').trim();
        if (raw.startsWith('//')) protocolRelativeCount++;
        if (!isHttps) continue;
        const url = resolve(raw, finalUrl);
        if (url?.protocol !== 'http:') continue;
        mixedContent.count++;
        if (mixedContent.urls.length < MIXED_CONTENT_SAMPLE) mixedContent.urls.push(url.href.slice(0, MAX_MIXED_URL));
      }
    }

    let insecureFormCount = 0;
    for (const el of $('form').toArray()) {
      if (resolve($(el).attr('action') ?? '', finalUrl)?.protocol === 'http:') insecureFormCount++;
    }

    const pageOrigin = resolve(finalUrl, finalUrl)?.origin;
    let unsafeBlankCount = 0;
    for (const el of $('a[href]').toArray()) {
      const href = ($(el).attr('href') ?? '').trim();
      if (href.startsWith('//')) protocolRelativeCount++;
      if (($(el).attr('target') ?? '').trim().toLowerCase() !== '_blank') continue;
      const rel = ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('noopener') || rel.includes('noreferrer')) continue;
      const url = resolve(href, finalUrl);
      // Only http(s) targets open a window with an opener; mailto:, tel:, javascript: do not.
      if (url && (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== pageOrigin) unsafeBlankCount++;
    }

    return { security, mixedContent, insecureFormCount, unsafeBlankCount, protocolRelativeCount };
  },
};
