import { describe, expect, it } from 'vitest';
import type { ImageRow } from '../storage/images.js';
import { formatImageCells, formatSize, imageFooter } from './images-view-model.js';

const row = (over: Partial<ImageRow> = {}): ImageRow => ({
  url: 'https://e.com/a.png', statusCode: 200, fetchStatus: 'non-html', contentType: 'image/png; q=1', sizeBytes: 2048,
  redirectUrl: null, pages: 3, noAlt: 1, alt: 'A cat', ...over,
});

describe('images view model', () => {
  it('formats sizes in B, KB and MB', () => {
    expect(formatSize(null)).toBe('');
    expect(formatSize(999)).toBe('999 B');
    expect(formatSize(2048)).toBe('2.0 KB');
    expect(formatSize(150 * 1024)).toBe('150 KB');
    expect(formatSize(3.5 * 1024 * 1024)).toBe('3.5 MB');
  });

  it('formats a fetched image, and says why an image has no status', () => {
    expect(formatImageCells(row())).toEqual({ url: 'https://e.com/a.png', status: '200', type: 'image/png', size: '2.0 KB', pages: '3', noAlt: '1' });
    expect(formatImageCells(row({ statusCode: null, fetchStatus: null, contentType: '', sizeBytes: null })).status).toBe('Not fetched');
    expect(formatImageCells(row({ statusCode: null, fetchStatus: 'blocked-robots' })).status).toBe('Blocked');
    expect(formatImageCells(row({ statusCode: null, fetchStatus: 'network-error' })).status).toBe('No response');
  });

  it('sanitizes the crawled text it shows', () => {
    expect(formatImageCells(row({ url: 'https://e.com/\u001b[2Jx.png', contentType: 'image/\u0007png' })).url).not.toContain('\u001b');
    expect(imageFooter(row({ alt: 'bad\u001b]0;title\u0007' }))[1]).toBe('Alt: bad\ufffd]0;title\ufffd');
  });

  it('shows the full URL, then the alt text or redirect, under the table', () => {
    expect(imageFooter(undefined)).toEqual(['', '']);
    expect(imageFooter(row())).toEqual(['https://e.com/a.png', 'Alt: A cat']);
    expect(imageFooter(row({ alt: null }))).toEqual(['https://e.com/a.png', 'No alt text']);
    expect(imageFooter(row({ pages: 0, alt: null }))).toEqual(['https://e.com/a.png', 'Not shown with <img> on any crawled page (linked)']);
    expect(imageFooter(row({ redirectUrl: 'https://e.com/b.png' }))[1]).toBe('Alt: A cat  ·  Redirects to https://e.com/b.png');
  });
});
