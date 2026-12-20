import { describe, expect, it } from 'vitest';
import { personalConfigPath } from './paths.js';

describe('personalConfigPath', () => {
    it.each([
        ['linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/u', '/cfg/mumbling-toad/config.json'],
        ['linux', {}, '/home/u', '/home/u/.config/mumbling-toad/config.json'],
        ['darwin', {}, '/Users/u', '/Users/u/Library/Application Support/mumbling-toad/config.json'],
        ['win32', { APPDATA: 'C:\\Roam' }, 'C:\\Users\\u', 'C:\\Roam\\mumbling-toad\\config.json'],
        ['win32', {}, 'C:\\Users\\u', 'C:\\Users\\u\\AppData\\Roaming\\mumbling-toad\\config.json'],
    ] as const)('on %s with %j', (platform, env, home, expected) => {
        expect(personalConfigPath({ platform, env, home })).toBe(expected);
    });
});
