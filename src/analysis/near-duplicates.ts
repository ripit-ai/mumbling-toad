/**
 * Near-duplicate content: LSH over MinHash signatures, in typed arrays only (a session can have a million
 * candidate pages; a Map or an object per page is the kind of heap growth that crashed the app before).
 */
import { SIGNATURE_SIZE, similarity } from '../crawler/minhash.js';

const BANDS = 8;
const ROWS = SIGNATURE_SIZE / BANDS;
/** Each member of a bucket is compared with at most this many members (the bucket's first ones). */
const MAX_COMPARISONS = 50;

export interface NearDuplicates {
    /** By position: other pages in its near-duplicate cluster; 0 when it has none. */
    members: Int32Array;
    /** By position: its best similarity to a page it was compared with, 0–1. */
    best: Float32Array;
}

function bandKey(sigs: Uint32Array, i: number, band: number): number {
    let h = 0x811c9dc5;
    const start = i * SIGNATURE_SIZE + band * ROWS;
    for (let k = start; k < start + ROWS; k++) {
        h ^= sigs[k]!;
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** Positions ordered by band key: a numeric sort of key·2^bits + position when it fits in a double. */
function sortedByKey(keys: Uint32Array): Uint32Array {
    const n = keys.length;
    const bits = Math.max(1, Math.ceil(Math.log2(n + 1)));
    if (bits <= 21) {
        const packed = new Float64Array(n);
        const scale = 2 ** bits;
        for (let i = 0; i < n; i++) packed[i] = keys[i]! * scale + i;
        packed.sort();
        const order = new Uint32Array(n);
        for (let i = 0; i < n; i++) order[i] = packed[i]! % scale;
        return order;
    }
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    return order.sort((a, b) => keys[a]! - keys[b]!);
}

/**
 * For signatures packed in `sigs` (SIGNATURE_SIZE values each) and their content hash group ids (equal id:
 * the same content hash, an exact duplicate, never a near one), the near-duplicate cluster of each page:
 * pages whose estimated similarity is at least `threshold` are joined (union-find), across 8 bands of 8 rows.
 */
export function findNearDuplicates(sigs: Uint32Array, hashIds: ArrayLike<number>, threshold: number): NearDuplicates {
    const n = sigs.length / SIGNATURE_SIZE;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const best = new Float32Array(n);
    const find = (x: number): number => {
        while (parent[x] !== x) {
            parent[x] = parent[parent[x]!]!;
            x = parent[x]!;
        }
        return x;
    };
    const keys = new Uint32Array(n);
    for (let band = 0; band < BANDS; band++) {
        for (let i = 0; i < n; i++) keys[i] = bandKey(sigs, i, band);
        const order = sortedByKey(keys);
        for (let start = 0; start < n; ) {
            let end = start + 1;
            while (end < n && keys[order[end]!] === keys[order[start]!]) end++;
            for (let j = start + 1; j < end; j++) {
                const b = order[j]!;
                for (let k = start; k < Math.min(j, start + MAX_COMPARISONS); k++) {
                    const a = order[k]!;
                    if (hashIds[a] === hashIds[b]) continue;
                    const sim = similarity(sigs, sigs, a * SIGNATURE_SIZE, b * SIGNATURE_SIZE);
                    if (sim < threshold) continue;
                    if (sim > best[a]!) best[a] = sim;
                    if (sim > best[b]!) best[b] = sim;
                    const ra = find(a);
                    const rb = find(b);
                    if (ra !== rb) parent[ra] = rb;
                }
            }
            start = end;
        }
    }
    const size = new Int32Array(n);
    for (let i = 0; i < n; i++) if (best[i]! > 0) size[find(i)]!++;
    const members = new Int32Array(n);
    for (let i = 0; i < n; i++) if (best[i]! > 0) members[i] = size[find(i)]! - 1;
    return { members, best };
}
