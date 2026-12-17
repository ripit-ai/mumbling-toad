import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { truncateCell } from './table-window.js';
import { formatIssueCells, issueFooter, type IssueRow } from './issues-view-model.js';

interface IssuesViewProps {
  rows: IssueRow[];
  isFocused: boolean;
  width: number;
  height: number;
  /** Enter on an issue: show the pages that have it. */
  onDrill: (issueId: string) => void;
}

const TYPE_WIDTH = 13;
const PRIORITY_WIDTH = 10;
const CATEGORY_WIDTH = 16;
const URLS_WIDTH = 8;
/** Title, column header with its border, the margin above the footer and the two footer lines. */
const CHROME_ROWS = 6;

const TYPE_COLORS: Record<IssueRow['def']['type'], string> = { issue: 'red', warning: 'yellow', opportunity: 'cyan', info: 'gray' };
const PRIORITY_COLORS: Record<IssueRow['def']['priority'], string> = { high: 'red', medium: 'yellow', low: 'gray' };

/** The `2` view: one row per issue that some page has, with the selected issue's description and fix below. */
export const IssuesView: React.FC<IssuesViewProps> = ({ rows, isFocused, width, height, onDrill }) => {
  // The selected issue, and its index when last seen. Rows re-sort by count during a crawl, so the selection
  // follows the issue id; if the issue is gone (a re-analysis), it stays at the same place, clamped to the list.
  const [selected, setSelected] = useState<{ id: string | undefined; index: number }>({ id: undefined, index: 0 });
  const [scroll, setScroll] = useState(0);
  const visibleRows = Math.max(1, height - CHROME_ROWS);
  const found = selected.id === undefined ? -1 : rows.findIndex(r => r.def.id === selected.id);
  const current = found >= 0 ? found : Math.max(0, Math.min(selected.index, rows.length - 1));
  const currentId = rows[current]?.def.id;

  // Hold on to the issue shown selected (the first row at first, or the fallback), not to its place.
  useEffect(() => {
    if (currentId !== undefined && (currentId !== selected.id || current !== selected.index)) {
      setSelected({ id: currentId, index: current });
    }
  }, [currentId, current, selected]);

  useEffect(() => {
    if (current < scroll) setScroll(current);
    else if (current >= scroll + visibleRows) setScroll(current - visibleRows + 1);
  }, [current, scroll, visibleRows]);

  useInput((_input, key) => {
    const select = (index: number) => setSelected({ id: rows[index]?.def.id, index });
    if (key.upArrow) select(Math.max(0, current - 1));
    else if (key.downArrow) select(Math.max(0, Math.min(rows.length - 1, current + 1)));
    else if (key.return && rows[current]) onDrill(rows[current].def.id);
  }, { isActive: isFocused });

  const issueWidth = Math.max(10, width - TYPE_WIDTH - PRIORITY_WIDTH - CATEGORY_WIDTH - URLS_WIDTH);
  const start = Math.max(0, Math.min(scroll, rows.length - visibleRows));
  const shown = rows.slice(start, start + visibleRows);
  const [description, fix] = issueFooter(rows[current]);
  const cell = (w: number, text: string, props: React.ComponentProps<typeof Text> = {}, right = false) => (
    <Box width={w} paddingX={1} justifyContent={right ? 'flex-end' : 'flex-start'}>
      <Text wrap="truncate" {...props}>{truncateCell(text, w - 2)}</Text>
    </Box>
  );

  return (
    <Box flexDirection="column" width={width} height={height} overflowY="hidden">
      <Box justifyContent="center">
        <Text bold underline={isFocused}>{rows.length > 0 ? `Issues · ${rows.length}` : 'Issues'}</Text>
      </Box>
      <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
        {cell(TYPE_WIDTH, 'Type', { bold: true })}
        {cell(PRIORITY_WIDTH, 'Priority', { bold: true })}
        {cell(CATEGORY_WIDTH, 'Category', { bold: true })}
        {cell(issueWidth, 'Issue', { bold: true })}
        {cell(URLS_WIDTH, 'URLs', { bold: true }, true)}
      </Box>
      <Box flexDirection="column" height={visibleRows}>
        {rows.length === 0 ? (
          <Box paddingX={1}><Text color="gray">No issues found (run a crawl, or press a to analyze)</Text></Box>
        ) : (
          shown.map((row, i) => {
            const isSelected = start + i === current;
            const cells = formatIssueCells(row);
            const style = (color: string | undefined) =>
              isSelected ? { backgroundColor: 'blue', color: 'white' } : { color };
            return (
              <Box key={row.def.id} height={1}>
                {cell(TYPE_WIDTH, cells.type, style(TYPE_COLORS[row.def.type]))}
                {cell(PRIORITY_WIDTH, cells.priority, style(PRIORITY_COLORS[row.def.priority]))}
                {cell(CATEGORY_WIDTH, cells.category, style(undefined))}
                {cell(issueWidth, cells.issue, style(undefined))}
                {cell(URLS_WIDTH, cells.urls, style(undefined), true)}
              </Box>
            );
          })
        )}
      </Box>
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        <Text wrap="truncate">{description || ' '}</Text>
        <Text color="green" wrap="truncate">{fix || ' '}</Text>
      </Box>
    </Box>
  );
};
