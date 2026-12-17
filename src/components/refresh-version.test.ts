import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageData } from '../crawler/types.js';
import { isDefaultQuery, type PageQuery } from '../storage/page-query.js';
import { makePage } from '../test-support/pages.js';
import { useRefreshVersion } from './refresh-version.js';
import { Table } from './table.js';

class FakeStdout extends EventEmitter {
    columns = 120;
    rows = 30;
    isTTY = true;
    write = (): boolean => true;
}

/** The app's wiring: the Pages table reads its window at the throttled version while the query isn't the default. */
function Harness({ dataVersion, query, read }: { dataVersion: number; query: PageQuery; read: (q: PageQuery) => void }) {
    const version = useRefreshVersion(dataVersion, !isDefaultQuery(query));
    const getRows = React.useCallback(
        (offset: number, limit: number): PageData[] => {
            read(query);
            return Array.from({ length: Math.min(limit, 3) }, (_, i) => makePage(`https://e.com/p${offset + i}`, { seq: offset + i + 1 }));
        },
        [query, read],
    );
    return React.createElement(Table, {
        key: JSON.stringify(query),
        total: 3,
        getRows,
        dataVersion: version,
        isFocused: false,
        width: 110,
        availableHeight: 12,
    });
}

describe('useRefreshVersion with the Pages table', () => {
    beforeEach(() => {
        // Only the timers: React's scheduler keeps its real setImmediate, so effects still run.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        // The repo compiles JSX with the classic transform (tsconfig `jsx: react`); React 19 says so once.
        const warn = console.warn;
        vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
            if (!String(args[0]).includes('outdated JSX transform')) warn(...args);
        });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** Let `ms` of fake time pass in small steps, with React's (real) scheduler running between them. */
    const elapse = async (ms: number) => {
        for (let t = 0; t < ms; t += 10) {
            await vi.advanceTimersByTimeAsync(10);
            await new Promise((resolve) => setImmediate(resolve));
        }
    };

    const mount = (query: PageQuery) => {
        const read = vi.fn<(q: PageQuery) => void>();
        const app = render(React.createElement(Harness, { dataVersion: 0, query, read }), {
            stdout: new FakeStdout() as unknown as NodeJS.WriteStream,
            debug: true,
            patchConsole: false,
        });
        const update = (dataVersion: number, q: PageQuery = query) =>
            app.rerender(React.createElement(Harness, { dataVersion, query: q, read }));
        return { app, read, update };
    };

    it('refetches a sorted window once for several data writes within a second, after the last of them', async () => {
        const { app, read, update } = mount({ sort: 'responseTimeMs' });
        try {
            expect(read).toHaveBeenCalledTimes(1);
            read.mockClear();
            for (let v = 1; v <= 4; v++) {
                update(v);
                await elapse(200);
            }
            // 800 ms in: nothing re-read yet.
            expect(read).toHaveBeenCalledTimes(0);
            await elapse(1000);
            expect(read).toHaveBeenCalledTimes(1);
            // Quiet afterwards: the trailing read showed the final state.
            await elapse(3000);
            expect(read).toHaveBeenCalledTimes(1);
        } finally {
            app.unmount();
        }
    });

    it('keeps the default query at the write cadence', async () => {
        const { app, read, update } = mount({});
        try {
            read.mockClear();
            for (let v = 1; v <= 4; v++) {
                update(v);
                await elapse(250);
            }
            expect(read).toHaveBeenCalledTimes(4);
        } finally {
            app.unmount();
        }
    });

    it('reads at once when the query changes, without waiting for the throttle', async () => {
        const { app, read, update } = mount({ sort: 'responseTimeMs' });
        try {
            update(1);
            await elapse(100);
            read.mockClear();
            const next: PageQuery = { sort: 'responseTimeMs', dir: 'desc' };
            update(1, next);
            expect(read).toHaveBeenCalledWith(next);
        } finally {
            app.unmount();
        }
    });
});
