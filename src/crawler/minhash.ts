/**
 * MinHash signatures of a text's 3-word shingles, for near-duplicate detection: the fraction of equal slots
 * of two signatures estimates the Jaccard similarity of the two shingle sets.
 */

export const SIGNATURE_SIZE = 64;
const SHINGLE_WORDS = 3;
/** The hash functions are h_i(x) = (a_i·x + b_i) mod P over each shingle's 32-bit FNV-1a hash. */
const P = 4294967311;

/** Fixed coefficients from a seeded xorshift, so every run (and every database) uses the same functions. */
const [A, B] = (() => {
    let s = 0x9e3779b9;
    const next = () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return s >>> 0;
    };
    const a = new Float64Array(SIGNATURE_SIZE);
    const b = new Float64Array(SIGNATURE_SIZE);
    for (let i = 0; i < SIGNATURE_SIZE; i++) {
        a[i] = 1 + (next() % (P - 1));
        b[i] = next();
    }
    return [a, b];
})();

function fnv1a(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** (a·x + b) mod P, exactly: x is split into 16-bit halves so no product passes 2^53. */
function permute(a: number, b: number, x: number): number {
    const hi = x >>> 16;
    const lo = x & 0xffff;
    let r = ((a * hi) % P) * 65536 % P;
    r = (r + a * lo) % P;
    return (r + b) % P;
}

/** The signature of `text` (words split on whitespace), or null when it has fewer than 3 words. */
export function minhash(text: string): Uint32Array | null {
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length < SHINGLE_WORDS) return null;
    const mins = new Float64Array(SIGNATURE_SIZE).fill(Infinity);
    const seen = new Set<number>();
    for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) {
        const x = fnv1a(words.slice(i, i + SHINGLE_WORDS).join(' '));
        if (seen.has(x)) continue;
        seen.add(x);
        for (let k = 0; k < SIGNATURE_SIZE; k++) {
            const v = permute(A[k]!, B[k]!, x);
            if (v < mins[k]!) mins[k] = v;
        }
    }
    const out = new Uint32Array(SIGNATURE_SIZE);
    for (let k = 0; k < SIGNATURE_SIZE; k++) out[k] = mins[k]! % 4294967296;
    return out;
}

/** Fraction of equal slots, 0–1. */
export function similarity(a: Uint32Array, b: Uint32Array, aOffset = 0, bOffset = 0): number {
    let same = 0;
    for (let k = 0; k < SIGNATURE_SIZE; k++) if (a[aOffset + k] === b[bOffset + k]) same++;
    return same / SIGNATURE_SIZE;
}

/** 256 bytes, little-endian. */
export function signatureToBlob(s: Uint32Array): Uint8Array {
    const out = new Uint8Array(SIGNATURE_SIZE * 4);
    const view = new DataView(out.buffer);
    for (let k = 0; k < SIGNATURE_SIZE; k++) view.setUint32(k * 4, s[k]!, true);
    return out;
}

export function blobToSignature(b: Uint8Array): Uint32Array {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = new Uint32Array(SIGNATURE_SIZE);
    for (let k = 0; k < SIGNATURE_SIZE; k++) out[k] = view.getUint32(k * 4, true);
    return out;
}
