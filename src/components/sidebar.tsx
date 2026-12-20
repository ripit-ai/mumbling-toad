import React, { useState, useEffect, useImperativeHandle, forwardRef } from 'react';
import { Box, Text, useInput } from 'ink';
import { CrawlStats } from '../crawler/types.js';
import { computeScrollbar } from '../scrollbar.js';
import { sanitizeForTerminal } from '../utils.js';
import { useNow } from '../hooks/use-now.js';

interface SidebarProps {
  stats: CrawlStats;
  isFocused?: boolean;
  availableHeight?: number;
}

export interface SidebarHandle {
  adjustScroll: (delta: number) => void;
}

const formatDuration = (ms: number): string => {
  if (ms <= 0) return '00:00';
  const seconds = Math.floor(ms / 1000);
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
};

interface StatRow {
  type: 'pair' | 'separator' | 'label';
  label?: string;
  value?: string;
  valueColor?: string;
  valueBold?: boolean;
  labelDim?: boolean;
}

/** Whether the run's clock is running: started and not stopped (stats saved before `endTime` existed lack it). */
export function clockRunning(stats: CrawlStats): boolean {
  return stats.startTime > 0 && !stats.endTime;
}

/** The run's elapsed time, less paused time: up to `now` while the clock runs, up to where it stopped otherwise. */
export function elapsedMs(stats: CrawlStats, now: number): number {
  if (stats.startTime <= 0) return 0;
  return Math.max(0, (stats.endTime || now) - stats.startTime - stats.pausedDurationMs);
}

const DEPTH_BAR_WIDTH = 10;
const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

/** One row per depth with a bar against the largest; none when every page is at depth 0, as in a list crawl. */
function depthRows(depths: Record<string, number>): StatRow[] {
  const entries = Object.entries(depths).sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10));
  if (entries.every(([depth]) => depth === '0')) return [];
  const most = Math.max(...entries.map(([, n]) => n));
  return [
    { type: 'label', label: 'Crawl Depth:', labelDim: true },
    ...entries.map(([depth, n]): StatRow => {
      const eighths = Math.max(1, Math.round((n / most) * DEPTH_BAR_WIDTH * 8));
      const bar = '█'.repeat(Math.floor(eighths / 8)) + EIGHTHS[eighths % 8];
      return { type: 'pair', label: `${depth.padEnd(3)} ${bar}`, value: String(n), valueColor: 'blue' };
    }),
  ];
}

export function buildStatRows(stats: CrawlStats, now: number): StatRow[] {
  const elapsed = elapsedMs(stats, now);
  const elapsedSeconds = elapsed / 1000;
  const pagesPerSecond = elapsedSeconds > 0 ? (stats.pagesCrawled / elapsedSeconds).toFixed(1) : '0.0';
  const avgResponseTime = stats.pagesCrawled > 0
    ? Math.round(stats.totalResponseTimeMs / stats.pagesCrawled)
    : 0;

  const rows: StatRow[] = [
    { type: 'pair', label: 'Pages Crawled:', value: String(stats.pagesCrawled), valueColor: 'green', valueBold: true },
    { type: 'pair', label: 'Pages in Queue:', value: String(stats.pagesInQueue), valueColor: 'yellow', valueBold: true },
    { type: 'pair', label: 'Errors:', value: String(stats.errors), valueColor: stats.errors > 0 ? 'red' : 'green', valueBold: true },
    { type: 'pair', label: 'Blocked (robots.txt):', value: String(stats.blockedByRobots), valueColor: stats.blockedByRobots > 0 ? 'yellow' : undefined },
    ...(stats.throttle
      ? [{
          type: 'pair' as const,
          label: 'Throttled:',
          value: `${stats.throttle.concurrency} worker${stats.throttle.concurrency === 1 ? '' : 's'} · ${(stats.throttle.delayMs / 1000).toFixed(1)} s delay`,
          valueColor: 'yellow' as const,
        }]
      : []),
    { type: 'separator' },
    { type: 'pair', label: 'Elapsed Time:', value: formatDuration(elapsed) },
    { type: 'pair', label: 'Pages/Second:', value: pagesPerSecond },
    { type: 'pair', label: 'Avg Response:', value: `${avgResponseTime}ms` },
    { type: 'separator' },
    { type: 'pair', label: 'Unique URLs:', value: String(stats.uniqueUrlsFound) },
    { type: 'pair', label: 'Indexable:', value: String(stats.indexableCount), valueColor: 'green' },
    { type: 'pair', label: 'Non-Indexable:', value: String(stats.nonIndexableCount), valueColor: 'yellow' },
    { type: 'label', label: 'Status Codes:', labelDim: true },
  ];

  // One row per status class (2xx, 3xx, ...), in code order, like the content types below.
  const statusCodeEntries = Object.entries(stats.statusCodes).sort(([a], [b]) => a.localeCompare(b));
  for (const [code, count] of statusCodeEntries) {
    rows.push({ type: 'pair', label: code, value: String(count), valueColor: 'blue' });
  }

  rows.push({ type: 'label', label: 'Content Types:', labelDim: true });

  const contentTypeEntries = Object.entries(stats.contentTypes).sort(([, a], [, b]) => b - a);
  for (const [type, count] of contentTypeEntries) {
    // Content types come from crawled responses.
    rows.push({ type: 'pair', label: sanitizeForTerminal(type), value: String(count), valueColor: 'cyan' });
  }

  rows.push(...depthRows(stats.depths ?? {}));
  return rows;
}

const SCROLLBAR_WIDTH = 1;
const TITLE_HEIGHT = 2;
const BORDER_HEIGHT = 2;

export const Sidebar = forwardRef<SidebarHandle, SidebarProps>(function Sidebar({ stats, isFocused = false, availableHeight }, ref) {
  const [scrollOffset, setScrollOffset] = useState(0);

  // The UI keeps its own clock: once a second while the run is timing, whatever the crawl is doing.
  const now = useNow(1000, clockRunning(stats));
  const rows = buildStatRows(stats, now);
  const totalRows = rows.length;

  const innerHeight = availableHeight !== undefined
    ? availableHeight - BORDER_HEIGHT - TITLE_HEIGHT
    : totalRows;
  const visibleRows = Math.max(1, innerHeight);
  const needsScroll = totalRows > visibleRows;
  const maxScroll = Math.max(0, totalRows - visibleRows);

  useEffect(() => {
    if (scrollOffset > maxScroll) {
      setScrollOffset(maxScroll);
    }
  }, [maxScroll, scrollOffset]);

  useInput((_input, key) => {
    if (!isFocused) return;
    if (key.upArrow) {
      setScrollOffset(prev => Math.max(0, prev - 1));
    } else if (key.downArrow) {
      setScrollOffset(prev => Math.min(maxScroll, prev + 1));
    }
  }, { isActive: isFocused });

  useImperativeHandle(ref, () => ({
    adjustScroll: (delta: number) => {
      setScrollOffset(prev => Math.max(0, Math.min(maxScroll, prev + delta)));
    }
  }), [maxScroll]);

  const visibleSlice = rows.slice(scrollOffset, scrollOffset + visibleRows);

  const renderRow = (row: StatRow, idx: number) => {
    const key = `row-${scrollOffset + idx}`;
    switch (row.type) {
      case 'separator':
        return <Box key={key} marginY={1} borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor="gray" />;
      case 'label':
        return (
          <Box key={key} marginTop={1}>
            <Text dimColor={row.labelDim}>{row.label}</Text>
          </Box>
        );
      case 'pair':
        return (
          <Box key={key} justifyContent="space-between">
            <Text>{row.label}</Text>
            <Text bold={row.valueBold} color={row.valueColor}>{row.value}</Text>
          </Box>
        );
    }
  };

  return (
    <Box
      flexDirection="column"
      width="30%"
      minWidth={35}
      borderStyle="single"
      borderColor={isFocused ? 'cyan' : 'white'}
      paddingX={1}
      overflowY="hidden"
    >
      <Box justifyContent="center" marginBottom={1}>
        <Text bold underline={isFocused}>Crawl Statistics</Text>
      </Box>
      <Box flexDirection="row" flexGrow={1} overflowY="hidden">
        <Box flexDirection="column" flexGrow={1} overflowY="hidden">
          {visibleSlice.map(renderRow)}
        </Box>
        {needsScroll && (
          <Box flexDirection="column" width={SCROLLBAR_WIDTH} marginLeft={1}>
            {Array.from({ length: visibleRows }).map((_, idx) => {
              const scrollbar = computeScrollbar({
                totalRows,
                visibleRows,
                scrollOffset,
                trackHeight: visibleRows,
              });
              const isThumb = idx >= scrollbar.thumbStart && idx < scrollbar.thumbEnd;
              return <Text key={`track-${idx}`} color="gray">{isThumb ? '█' : '░'}</Text>;
            })}
          </Box>
        )}
      </Box>
    </Box>
  );
});
