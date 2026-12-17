import { describe, expect, it } from 'vitest';
import { buildStatRows } from './sidebar.js';

describe('buildStatRows', () => {
    it('shows the robots.txt blocked count', () => {
        const rows = buildStatRows({
            pagesCrawled: 3, pagesInQueue: 0, errors: 0, blockedByRobots: 2, startTime: 0, uniqueUrlsFound: 3,
            indexableCount: 3, nonIndexableCount: 0, statusCodes: {}, contentTypes: {},
            totalResponseTimeMs: 0, pausedDurationMs: 0,
        });
        const row = rows.find((r) => r.label === 'Blocked (robots.txt):');
        expect(row?.value).toBe('2');
    });
});
