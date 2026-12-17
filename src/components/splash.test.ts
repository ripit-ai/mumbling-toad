import { describe, expect, it } from 'vitest';
import { gradientColor, MUMBLES, splashLines as rows, SPLASH_WIDTH, WORDMARK } from './splash.js';

const splashLines = (tick: number, blink: boolean) => rows(tick, blink).map(([toad, bubble]) => toad + bubble);

describe('splashLines', () => {
  it('draws every line at the same width, within 60 columns', () => {
    for (const blink of [false, true]) {
      const lines = splashLines(0, blink);
      for (const line of lines) expect(line.length).toBe(SPLASH_WIDTH);
    }
    expect(SPLASH_WIDTH).toBeLessThanOrEqual(60);
  });

  it('closes the eyes when blinking and changes nothing else', () => {
    const open = splashLines(0, false);
    const shut = splashLines(0, true);
    expect(open.join('\n')).toContain('(o)');
    expect(shut.join('\n')).not.toContain('(o)');
    expect(shut.join('\n').replace(/\(-\)/g, '(o)')).toBe(open.join('\n'));
  });

  it('mumbles each line of MUMBLES in turn, wrapping around', () => {
    expect(splashLines(0, false).join('\n')).toContain(MUMBLES[0]);
    expect(splashLines(1, false).join('\n')).toContain(MUMBLES[1]);
    expect(splashLines(MUMBLES.length, false).join('\n')).toContain(MUMBLES[0]);
  });
});

describe('WORDMARK', () => {
  it('is two rows of the same width that fit beside the toad', () => {
    expect(WORDMARK).toHaveLength(2);
    expect(WORDMARK[0].length).toBe(WORDMARK[1].length);
    expect(WORDMARK[0].length).toBeLessThanOrEqual(SPLASH_WIDTH);
  });
});

describe('gradientColor', () => {
  it('runs from the first colour to the last as a 6-digit hex colour', () => {
    expect(gradientColor(0, 10)).toBe('#5fd35f');
    expect(gradientColor(9, 10)).toBe('#36c5f0');
    expect(gradientColor(4, 10)).toMatch(/^#[0-9a-f]{6}$/);
    expect(gradientColor(0, 1)).toBe('#5fd35f');
  });
});
