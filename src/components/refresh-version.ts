import { useEffect, useRef, useState } from 'react';

/** While throttled, views re-read after writes at most once per this many milliseconds. */
export const DATA_REFRESH_INTERVAL_MS = 1000;

/**
 * The data version a view re-reads at. Unthrottled, it is `dataVersion` itself, so the view re-reads on
 * every write flush. Throttled (an expensive query during a crawl), it follows `dataVersion` at most once
 * per `intervalMs`, on the trailing edge: the first write after a quiet spell starts the wait, later
 * writes fold into it, and the latest version is delivered at its end, so the final state always shows.
 * Only writes are throttled: a view re-reads at once whenever its own inputs (query, scroll) change.
 */
export function useRefreshVersion(dataVersion: number, throttled: boolean, intervalMs = DATA_REFRESH_INTERVAL_MS): number {
    // A ref, not state: following dataVersion unthrottled must not cost an extra render per flush.
    const shown = useRef(dataVersion);
    const latest = useRef(dataVersion);
    latest.current = dataVersion;
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [, rerender] = useState(0);
    if (!throttled) shown.current = dataVersion;

    useEffect(() => {
        if (!throttled) {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            return;
        }
        if (timer.current || shown.current === dataVersion) return;
        timer.current = setTimeout(() => {
            timer.current = null;
            shown.current = latest.current;
            rerender((n) => n + 1);
        }, intervalMs);
    }, [dataVersion, throttled, intervalMs]);
    useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current);
    }, []);

    return shown.current;
}
