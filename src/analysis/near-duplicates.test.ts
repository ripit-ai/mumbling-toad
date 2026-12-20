import { describe, expect, it } from 'vitest';
import { minhash, SIGNATURE_SIZE } from '../crawler/minhash.js';
import { findNearDuplicates } from './near-duplicates.js';

const words = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => `w${(i * 7919 + seed) % 100003}`);

/** One Uint32Array holding every signature, as the analysis builds it. */
function pack(texts: string[]): Uint32Array {
    const out = new Uint32Array(texts.length * SIGNATURE_SIZE);
    texts.forEach((t, i) => out.set(minhash(t)!, i * SIGNATURE_SIZE));
    return out;
}

const variant = (base: string[], at: number) => base.map((w, i) => (i === at ? 'changed' : w)).join(' ');

describe('findNearDuplicates', () => {
    it('joins pairs at or above the threshold into clusters', () => {
        const base = words(400);
        const texts = [variant(base, 10), variant(base, 200), variant(base, 390), words(400, 60_000).join(' ')];
        const r = findNearDuplicates(pack(texts), [1, 2, 3, 4], 0.9);
        expect(Array.from(r.members)).toEqual([2, 2, 2, 0]);
        for (const b of r.best.slice(0, 3)) expect(b).toBeGreaterThanOrEqual(0.9);
        expect(r.best[3]).toBe(0);
    });

    it('does not count exact duplicates (same hash) as near duplicates', () => {
        const t = words(300).join(' ');
        const r = findNearDuplicates(pack([t, t]), [7, 7], 0.9);
        expect(Array.from(r.members)).toEqual([0, 0]);
    });

    it('finds a near copy of a large group of identical pages, quickly', () => {
        const t = words(300).join(' ');
        const n = 5000;
        const sigs = new Uint32Array((n + 1) * SIGNATURE_SIZE);
        const one = minhash(t)!;
        for (let i = 0; i < n; i++) sigs.set(one, i * SIGNATURE_SIZE);
        sigs.set(minhash(variant(words(300), 150))!, n * SIGNATURE_SIZE);
        const hashes = [...Array.from({ length: n }, () => 1), 2];
        const started = performance.now();
        const r = findNearDuplicates(sigs, hashes, 0.9);
        expect(performance.now() - started).toBeLessThan(1000);
        expect(r.members[n]).toBeGreaterThanOrEqual(1);
    });
});
