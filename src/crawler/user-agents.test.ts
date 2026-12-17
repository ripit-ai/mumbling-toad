import { describe, expect, it } from 'vitest';
import { UA_PRESETS } from '../constants.js';
import { cyclePreset, presetFor } from './user-agents.js';

describe('UA_PRESETS', () => {
    it('lists the presets in order with their robots.txt tokens', () => {
        expect(UA_PRESETS.map((p) => [p.id, p.robotsUserAgent])).toEqual([
            ['mumblingtoad', 'MumblingToad'],
            ['googlebot-smartphone', 'Googlebot'],
            ['googlebot-desktop', 'Googlebot'],
            ['bingbot', 'bingbot'],
            ['chrome-desktop', '*'],
        ]);
        expect(UA_PRESETS[0]!.userAgent).toBe('MumblingToad SEO Crawler/1.0');
    });
});

describe('cyclePreset', () => {
    const first = UA_PRESETS[0]!;
    const last = UA_PRESETS[UA_PRESETS.length - 1]!;

    it('moves from MumblingToad to Googlebot Smartphone', () => {
        const next = cyclePreset({ userAgent: first.userAgent, robotsUserAgent: first.robotsUserAgent }, 1);
        expect(next).toEqual({ userAgent: UA_PRESETS[1]!.userAgent, robotsUserAgent: 'Googlebot' });
        expect(presetFor(next)?.label).toBe('Googlebot Smartphone');
    });

    it('wraps from the last preset to the first, and back', () => {
        const cur = { userAgent: last.userAgent, robotsUserAgent: last.robotsUserAgent };
        expect(cyclePreset(cur, 1)).toEqual({ userAgent: first.userAgent, robotsUserAgent: first.robotsUserAgent });
        expect(cyclePreset({ userAgent: first.userAgent, robotsUserAgent: first.robotsUserAgent }, -1)).toEqual({
            userAgent: last.userAgent,
            robotsUserAgent: last.robotsUserAgent,
        });
    });

    it('goes from a custom UA to the first preset (dir 1) or the last (dir -1)', () => {
        const custom = { userAgent: 'MyBot/2.0', robotsUserAgent: 'MyBot' };
        expect(cyclePreset(custom, 1)).toEqual({ userAgent: first.userAgent, robotsUserAgent: first.robotsUserAgent });
        expect(cyclePreset(custom, -1)).toEqual({ userAgent: last.userAgent, robotsUserAgent: last.robotsUserAgent });
        expect(presetFor(custom)).toBeUndefined();
    });
});
