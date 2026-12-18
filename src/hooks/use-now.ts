import { useEffect, useState } from 'react';

/**
 * The current time, re-rendering the component every `intervalMs` while `active`. Inactive, it is the time of
 * the last render and nothing is scheduled. This is the UI's own clock: a display that counts time (elapsed,
 * rates) keeps moving without waiting for the crawl to report.
 */
export function useNow(intervalMs: number, active: boolean): number {
	const [, setTick] = useState(0);

	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => setTick((n) => n + 1), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs, active]);

	return Date.now();
}
