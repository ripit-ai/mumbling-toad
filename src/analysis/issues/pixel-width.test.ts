import { describe, expect, it } from 'vitest';
import { charCount, normalizeText, pixelWidth } from './pixel-width.js';

describe('pixelWidth', () => {
    it('scales Arial advance widths', () => {
        expect(pixelWidth('Hello', 20)).toBe(46); // 4667 units
        expect(pixelWidth('iiii', 14)).toBe(12);
        expect(pixelWidth('W'.repeat(30), 20)).toBe(566);
        expect(pixelWidth('é', 20)).toBe(11); // outside the table → average 1079.2
        expect(pixelWidth('', 20)).toBe(0);
    });

    it('counts code points and normalizes for duplicates', () => {
        expect(charCount('😀ab')).toBe(3);
        expect(normalizeText('  Foo \n  BAR ')).toBe('foo bar');
    });
});
