import { describe, expect, it } from 'vitest';
import { blobToSignature, minhash, signatureToBlob, similarity, SIGNATURE_SIZE } from './minhash.js';

const words = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => `w${(i * 7919 + seed) % 100003}`).join(' ');

describe('minhash', () => {
    it('identical texts give similarity 1', () => {
        const t = words(300);
        expect(similarity(minhash(t)!, minhash(t)!)).toBe(1);
    });

    it('one word changed in a 300-word text gives similarity >= 0.9', () => {
        const a = words(300).split(' ');
        const b = [...a];
        b[150] = 'changed';
        expect(similarity(minhash(a.join(' '))!, minhash(b.join(' '))!)).toBeGreaterThanOrEqual(0.9);
    });

    it('unrelated texts give similarity < 0.3', () => {
        expect(similarity(minhash(words(300, 1))!, minhash(words(300, 50_000))!)).toBeLessThan(0.3);
    });

    it('fewer than 3 words gives null', () => {
        expect(minhash('two words')).toBeNull();
        expect(minhash('')).toBeNull();
    });

    it('signatures have 64 values and round-trip through a blob', () => {
        const s = minhash(words(50))!;
        expect(s.length).toBe(SIGNATURE_SIZE);
        expect(SIGNATURE_SIZE).toBe(64);
        const blob = signatureToBlob(s);
        expect(blob.byteLength).toBe(256);
        expect(Array.from(blobToSignature(blob))).toEqual(Array.from(s));
    });
});
