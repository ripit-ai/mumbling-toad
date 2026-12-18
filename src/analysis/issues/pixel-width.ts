/** Rendered text width estimated from Arial's advance widths, as search results display titles and snippets. */

export const ARIAL_UNITS_PER_EM = 2048;

/** Advance widths of code points 32–126, from Arial's `hmtx` table (Liberation Sans is identical). */
export const ARIAL_ADVANCE: readonly number[] = [
    569, 569, 727, 1139, 1139, 1821, 1366, 391, 682, 682, 797, 1196, 569, 682, 569, 569, 1139, 1139, 1139, 1139, 1139, 1139, 1139,
    1139, 1139, 1139, 569, 569, 1196, 1196, 1196, 1139, 2079, 1366, 1366, 1479, 1479, 1366, 1251, 1593, 1479, 569, 1024, 1366,
    1139, 1706, 1479, 1593, 1366, 1593, 1479, 1366, 1251, 1479, 1366, 1933, 1366, 1366, 1251, 569, 569, 569, 961, 1139, 682, 1139,
    1139, 1024, 1139, 1139, 569, 1139, 1139, 455, 455, 1024, 455, 1706, 1139, 1139, 1139, 1139, 682, 1024, 569, 1139, 1024, 1479,
    1024, 1024, 1024, 684, 532, 684, 1196,
];

const FIRST_CODE_POINT = 32;

/** Mean of ARIAL_ADVANCE (1079.2), used for every code point outside the table. */
export const ARIAL_AVERAGE = ARIAL_ADVANCE.reduce((a, b) => a + b, 0) / ARIAL_ADVANCE.length;

/** Width of `text` in pixels at `fontPx`, rounded to the nearest pixel. */
export function pixelWidth(text: string, fontPx: number): number {
    let units = 0;
    for (const ch of text) {
        units += ARIAL_ADVANCE[ch.codePointAt(0)! - FIRST_CODE_POINT] ?? ARIAL_AVERAGE;
    }
    return Math.round((units * fontPx) / ARIAL_UNITS_PER_EM);
}

/** Length in code points (an emoji counts once). */
export function charCount(text: string): number {
    return [...text].length;
}

/** The `C chars, P px` detail of a length issue. */
export function lengthDetail(text: string, fontPx: number): string {
    return `${charCount(text)} chars, ${pixelWidth(text, fontPx)} px`;
}

/** Whitespace collapsed, trimmed and lowercased, for duplicate comparison. */
export function normalizeText(text: string): string {
    return text.replace(/\s+/g, ' ').trim().toLowerCase();
}
