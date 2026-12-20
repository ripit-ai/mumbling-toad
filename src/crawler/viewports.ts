import { sanitizeForTerminal } from '../utils.js';
import type { Viewport, ViewportPreset } from './types.js';

export const VIEWPORT_PRESETS: readonly {
    preset: Exclude<ViewportPreset, 'custom'>;
    label: string;
    width: number;
    height: number;
    mobile: boolean;
}[] = [
    { preset: 'large-desktop', label: 'Large desktop', width: 1920, height: 1080, mobile: false },
    { preset: 'medium-desktop', label: 'Medium desktop', width: 1366, height: 768, mobile: false },
    { preset: 'small-desktop', label: 'Small desktop', width: 1024, height: 768, mobile: false },
    { preset: 'large-mobile', label: 'Large mobile', width: 414, height: 896, mobile: true },
    { preset: 'small-mobile', label: 'Small mobile', width: 360, height: 640, mobile: true },
];

/** Smallest and largest window side, in px. */
export const MIN_SIDE = 200;
export const MAX_SIDE = 4000;

export function isMobileViewport(v: Viewport): boolean {
    return VIEWPORT_PRESETS.some((p) => p.preset === v.preset && p.mobile);
}

export function viewportLabel(v: Viewport): string {
    const label = VIEWPORT_PRESETS.find((p) => p.preset === v.preset)?.label ?? 'Custom';
    // Stored options may come from someone else's database: show the raw values, made terminal-safe.
    return sanitizeForTerminal(`${label} ${v.width}×${v.height}`);
}

/** Cycles through the presets then `custom`; stepping onto `custom` keeps the current size. */
export function stepViewport(v: Viewport, dir: 1 | -1): Viewport {
    const order: ViewportPreset[] = [...VIEWPORT_PRESETS.map((p) => p.preset), 'custom'];
    const next = order[(order.indexOf(v.preset) + dir + order.length) % order.length]!;
    const preset = VIEWPORT_PRESETS.find((p) => p.preset === next);
    return preset
        ? { preset: preset.preset, width: preset.width, height: preset.height }
        : { preset: 'custom', width: v.width, height: v.height };
}

export function parseViewportSize(text: string): { width: number; height: number } | null {
    const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/.exec(text);
    if (!m) return null;
    const width = Number(m[1]);
    const height = Number(m[2]);
    if (width < MIN_SIDE || width > MAX_SIDE || height < MIN_SIDE || height > MAX_SIDE) return null;
    return { width, height };
}
