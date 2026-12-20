import { createHash } from 'node:crypto';
import type { Extractor } from './index.js';
import { minhash, signatureToBlob } from '../minhash.js';

/** Not part of a page's own content: site navigation and footer (as Screaming Frog), and non-text elements. */
const EXCLUDED = 'nav, footer, script, style, noscript, template, svg';

/**
 * The page's content text (body text without EXCLUDED elements, lowercased, whitespace collapsed), as an
 * MD5 hash for exact duplicates, a MinHash signature for near duplicates, and a lorem ipsum flag.
 */
export const contentExtractor: Extractor<{ contentHash: string | null; contentMinhash: Uint8Array | null; loremIpsum: boolean }> = {
  id: 'content',
  extract: ({ $ }) => {
    const body = $('body').first().clone();
    body.find(EXCLUDED).remove();
    // Block elements run together in .text(); a space between tags keeps words apart.
    const text = (body.html() ?? '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ');
    const content = $('<div>').html(text).text().toLowerCase().replace(/\s+/g, ' ').trim();
    const signature = minhash(content);
    return {
      contentHash: content === '' ? null : createHash('md5').update(content).digest('hex'),
      contentMinhash: signature ? signatureToBlob(signature) : null,
      loremIpsum: content.includes('lorem ipsum'),
    };
  },
};
