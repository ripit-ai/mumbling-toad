/**
 * The start screen's splash: a toad that blinks and mumbles in a thought bubble, over a two-row
 * block wordmark. Pure text here; prompt.tsx animates and colours it.
 */

/** What the toad mumbles, one at a time. Each fits the bubble (at most BUBBLE_TEXT characters). */
export const MUMBLES = [
  'mrrbl... links...',
  'hrrm, 200 OK',
  'ribbit? robots.txt',
  '*sniffs sitemap*',
  'mmh... canonicals',
  'grmbl, redirects',
] as const;

const BUBBLE_TEXT = 18;

const TOAD = [
  '      _____     _____ ',
  '     /  _  \\___/  _  \\',
  '    |  (o)  | |  (o)  |',
  '     \\_____/   \\_____/',
  '   .-\'               \'-.',
  '  /     \\_________/     \\',
  ' |  .   o         o   .  |',
  '  \\__/\\_/         \\_/\\__/',
];

/** Bubble rows, drawn to the right of the toad's first rows (the small o's trail down to its head). */
function bubble(text: string): string[] {
  const inner = text.padEnd(BUBBLE_TEXT);
  return [
    `   .${'-'.repeat(BUBBLE_TEXT + 2)}.`,
    `  (  ${inner} )`,
    ` o '${'-'.repeat(BUBBLE_TEXT + 2)}'`,
    'o',
  ];
}

const TOAD_WIDTH = Math.max(...TOAD.map((l) => l.length));

/** Width of every line splashLines returns. */
export const SPLASH_WIDTH = TOAD_WIDTH + 1 + Math.max(...bubble('').map((l) => l.length));

/** One splash row: the toad's part, then the bubble's (together SPLASH_WIDTH wide). */
export type SplashRow = [toad: string, bubble: string];

/**
 * The toad, its bubble showing MUMBLES[tick % length], every row padded to SPLASH_WIDTH. With `blink`
 * its eyes are shut: `(o)` becomes `(-)`.
 */
export function splashLines(tick: number, blink: boolean): SplashRow[] {
  const words = bubble(MUMBLES[((tick % MUMBLES.length) + MUMBLES.length) % MUMBLES.length] ?? '');
  // The bubble sits one row above the toad's eyes: rows 0..3 of the drawing (the first is bubble only).
  const rows = [''.padEnd(TOAD_WIDTH), ...TOAD.map((l) => l.padEnd(TOAD_WIDTH))];
  return rows.map((row, i) => {
    const eyes = blink ? row.replace(/\(o\)/g, '(-)') : row;
    return [`${eyes} `, (words[i] ?? '').padEnd(SPLASH_WIDTH - TOAD_WIDTH - 1)];
  });
}

/** "MUMBLING TOAD" in a two-row half-block font. */
export const WORDMARK: readonly [string, string] = [
  '█▀▄▀█ █ █ █▀▄▀█ █▄▄ █   █ █▄ █ █▀▀   ▀█▀ █▀█ ▄▀█ █▀▄',
  '█ ▀ █ █▄█ █ ▀ █ █▄█ █▄▄ █ █ ▀█ █▄█    █  █▄█ █▀█ █▄▀',
];

const FROM = [0x5f, 0xd3, 0x5f] as const;
const TO = [0x36, 0xc5, 0xf0] as const;

/** The wordmark's colour for column `i` of `width`: green at the left, shading to cyan at the right. */
export function gradientColor(i: number, width: number): string {
  const t = width <= 1 ? 0 : i / (width - 1);
  return '#' + FROM.map((a, k) => Math.round(a + ((TO[k] ?? a) - a) * t).toString(16).padStart(2, '0')).join('');
}
