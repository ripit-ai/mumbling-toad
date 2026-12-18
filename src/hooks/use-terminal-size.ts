import { useEffect, useState } from 'react';
import { useStdout } from 'ink';

export interface TerminalSize {
	/** undefined when stdout is not a terminal; callers keep their own fallback. */
	columns: number | undefined;
	rows: number | undefined;
}

/**
 * The terminal's size, re-rendering the component when it changes. Ink re-lays out on a resize but does
 * not re-render React, so sizes read from `stdout` during render stay stale until something else renders
 * (during a crawl the stats do, twice a second; when viewing a stored session nothing does).
 */
export function useTerminalSize(): TerminalSize {
	const { stdout } = useStdout();
	const [size, setSize] = useState<TerminalSize>(() => ({ columns: stdout?.columns, rows: stdout?.rows }));

	useEffect(() => {
		if (!stdout) return;
		const update = () => {
			setSize((prev) =>
				prev.columns === stdout.columns && prev.rows === stdout.rows ? prev : { columns: stdout.columns, rows: stdout.rows },
			);
		};
		stdout.on('resize', update);
		// A resize between the first render and this effect would otherwise be missed.
		update();
		return () => {
			stdout.off('resize', update);
		};
	}, [stdout]);

	return size;
}
