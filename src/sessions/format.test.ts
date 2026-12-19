import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';
import type { SessionRecord } from '../storage/sessions.js';
import { formatSessionList } from './format.js';

function rec(id: number, over: Partial<SessionRecord> = {}): SessionRecord {
    return {
        id,
        startUrl: `https://site${id}.test/`,
        options: DEFAULT_CRAWL_OPTIONS,
        status: 'stopped',
        scopeHost: null,
        createdAt: 0,
        startedAt: new Date(2026, 11, 15, 9, 5).getTime(),
        endedAt: null,
        updatedAt: 0,
        appVersion: 't',
        crawleeVersion: 't',
        ownerPid: null,
        heartbeatAt: null,
        stats: null,
        pausedDurationMs: 0,
        analysisStatus: null,
        analysisCompletedAt: null,
        sitemapsReadAt: null,
        mode: 'spider',
        listSource: null,
        ...over,
    };
}

describe('formatSessionList', () => {
    it('prints a header and one aligned line per session', () => {
        const sessions = [
            rec(12, { status: 'finished', startUrl: 'https://a-much-longer-host.test/', endedAt: new Date(2026, 11, 15, 10, 0).getTime() }),
            rec(3),
        ];
        const out = formatSessionList(sessions, new Map([[12, 1500], [3, 7]]), new Map([[12, 0], [3, 42]]));
        const lines = out.split('\n');
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatch(/^ID\s+STATUS\s+START URL\s+STARTED\s+ENDED\s+PAGES\s+QUEUED$/);
        expect(lines[1]).toMatch(/^12\s+finished\s+https:\/\/a-much-longer-host\.test\/\s+2026-12-15 09:05\s+2026-12-15 10:00\s+1500\s+0$/);
        expect(lines[2]).toMatch(/^ 3\s+stopped\s+https:\/\/site3\.test\/\s+2026-12-15 09:05\s+-\s+7\s+42$/);
        // Columns line up: each column starts at the same offset on every line.
        const col = (line: string, text: string) => line.indexOf(text);
        expect(col(lines[1]!, 'finished')).toBe(col(lines[0]!, 'STATUS'));
        expect(col(lines[2]!, 'stopped')).toBe(col(lines[0]!, 'STATUS'));
        expect(col(lines[2]!, 'https://site3')).toBe(col(lines[0]!, 'START URL'));
        expect(lines[1]!.length).toBe(lines[0]!.length);
        expect(lines[2]!.length).toBe(lines[0]!.length);
    });

    it('shows 0 for sessions missing from the count maps', () => {
        const out = formatSessionList([rec(1)], new Map(), new Map());
        expect(out.split('\n')[1]).toMatch(/\s0\s+0$/);
    });

    it('neutralizes terminal escape sequences in stored values', () => {
        const out = formatSessionList(
            [rec(1, { startUrl: 'https://e.test/\u001b]0;evil\u0007', status: 'stopped\u001b[31m' as never })],
            new Map(),
            new Map(),
        );
        expect(out).not.toContain('\u001b');
        expect(out).not.toContain('\u0007');
        expect(out).toContain('https://e.test/\uFFFD]0;evil\uFFFD');
        expect(out).toContain('stopped\uFFFD[31m');
    });
});
