import { describe, expect, it } from 'vitest';
import { isMobileViewport, parseViewportSize, stepViewport, viewportLabel } from './viewports.js';
import type { Viewport } from './types.js';

const medium: Viewport = { preset: 'medium-desktop', width: 1366, height: 768 };

describe('viewports', () => {
    it('labels presets and custom sizes', () => {
        expect(viewportLabel(medium)).toBe('Medium desktop 1366×768');
        expect(viewportLabel({ preset: 'custom', width: 1440, height: 900 })).toBe('Custom 1440×900');
    });

    it('steps through presets then custom, wrapping', () => {
        expect(stepViewport(medium, 1).preset).toBe('small-desktop');
        expect(stepViewport(medium, -1).preset).toBe('large-desktop');
        expect(stepViewport({ preset: 'small-mobile', width: 360, height: 640 }, 1)).toEqual({
            preset: 'custom',
            width: 360,
            height: 640,
        });
        expect(stepViewport({ preset: 'custom', width: 500, height: 500 }, 1).preset).toBe('large-desktop');
    });

    it('flags only mobile presets', () => {
        expect(isMobileViewport({ preset: 'large-mobile', width: 414, height: 896 })).toBe(true);
        expect(isMobileViewport({ preset: 'small-mobile', width: 360, height: 640 })).toBe(true);
        expect(isMobileViewport(medium)).toBe(false);
        expect(isMobileViewport({ preset: 'custom', width: 360, height: 640 })).toBe(false);
    });

    it('parses sizes', () => {
        expect(parseViewportSize('1440x900')).toEqual({ width: 1440, height: 900 });
        expect(parseViewportSize('1440×900')).toEqual({ width: 1440, height: 900 });
        expect(parseViewportSize(' 800 × 600 ')).toEqual({ width: 800, height: 600 });
        for (const bad of ['199x900', '1440x4001', 'abc', '1440x', '14.5x900']) {
            expect(parseViewportSize(bad)).toBeNull();
        }
    });
});

describe('viewportLabel with a malformed stored viewport', () => {
    it('never emits escape characters and does not throw', () => {
        const bad = { preset: 'x\u001b[31m', width: '\u001b[31m9', height: '\u001b]0;t\u0007' } as unknown as Viewport;
        const label = viewportLabel(bad);
        expect(label).not.toContain('\u001b');
        expect(label).not.toContain('\u0007');
        expect(viewportLabel({ preset: 'nope', width: 1.5, height: undefined } as unknown as Viewport)).toContain('Custom');
    });
});
