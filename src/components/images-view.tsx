import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ImageRow } from '../storage/images.js';
import { truncateCell } from './table-window.js';
import { formatImageCells, imageFooter } from './images-view-model.js';

interface ImagesViewProps {
  /** Image URLs in the session. */
  total: number;
  /** Rows `offset .. offset + limit - 1`, in discovery order. */
  getRows: (offset: number, limit: number) => ImageRow[];
  /** Changes when the rows may have changed (after writes, throttled while crawling). */
  dataVersion: number;
  isFocused: boolean;
  width: number;
  height: number;
  /** Enter on an image: show the pages that use it. */
  onDrill: (imageUrl: string) => void;
}

const STATUS_WIDTH = 13;
const TYPE_WIDTH = 14;
const SIZE_WIDTH = 10;
const PAGES_WIDTH = 8;
const NO_ALT_WIDTH = 9;
/** Title, column header with its border, the margin above the footer and the two footer lines. */
const CHROME_ROWS = 6;

const statusColor = (row: ImageRow): string | undefined => {
  if (row.statusCode === null) return row.fetchStatus === null ? 'gray' : 'red';
  if (row.statusCode >= 400) return 'red';
  if (row.statusCode >= 300) return 'yellow';
  return 'green';
};

/**
 * The `3` view: one row per image URL (shown with <img> on a crawled page, or fetched), in discovery order,
 * with its response and how many pages use it. Only the visible window is read.
 */
export const ImagesView: React.FC<ImagesViewProps> = ({ total, getRows, dataVersion, isFocused, width, height, onDrill }) => {
  const [selected, setSelected] = useState(0);
  const [scroll, setScroll] = useState(0);
  const visibleRows = Math.max(1, height - CHROME_ROWS);
  const current = Math.max(0, Math.min(selected, total - 1));
  const start = Math.max(0, Math.min(scroll, total - visibleRows));

  useEffect(() => {
    if (current < scroll) setScroll(current);
    else if (current >= scroll + visibleRows) setScroll(current - visibleRows + 1);
  }, [current, scroll, visibleRows]);

  // dataVersion re-reads the window after writes.
  const shown = useMemo(() => (total > 0 ? getRows(start, visibleRows) : []), [getRows, start, visibleRows, total, dataVersion]);
  const currentRow = shown[current - start];

  useInput((_input, key) => {
    const page = Math.max(1, visibleRows - 1);
    if (key.upArrow) setSelected(Math.max(0, current - 1));
    else if (key.downArrow) setSelected(Math.min(total - 1, current + 1));
    else if (key.pageUp) setSelected(Math.max(0, current - page));
    else if (key.pageDown) setSelected(Math.min(total - 1, current + page));
    else if (key.home) setSelected(0);
    else if (key.end) setSelected(Math.max(0, total - 1));
    else if (key.return && currentRow) onDrill(currentRow.url);
  }, { isActive: isFocused });

  const urlWidth = Math.max(10, width - STATUS_WIDTH - TYPE_WIDTH - SIZE_WIDTH - PAGES_WIDTH - NO_ALT_WIDTH);
  const [fullUrl, detail] = imageFooter(currentRow);
  const cell = (w: number, text: string, props: React.ComponentProps<typeof Text> = {}, right = false) => (
    <Box width={w} paddingX={1} justifyContent={right ? 'flex-end' : 'flex-start'}>
      <Text wrap="truncate" {...props}>{truncateCell(text, w - 2)}</Text>
    </Box>
  );

  return (
    <Box flexDirection="column" width={width} height={height} overflowY="hidden">
      <Box justifyContent="center">
        <Text bold underline={isFocused}>{total > 0 ? `Images · ${total}` : 'Images'}</Text>
      </Box>
      <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
        {cell(urlWidth, 'Image URL', { bold: true })}
        {cell(STATUS_WIDTH, 'Status', { bold: true })}
        {cell(TYPE_WIDTH, 'Type', { bold: true })}
        {cell(SIZE_WIDTH, 'Size', { bold: true }, true)}
        {cell(PAGES_WIDTH, 'Pages', { bold: true }, true)}
        {cell(NO_ALT_WIDTH, 'No alt', { bold: true }, true)}
      </Box>
      <Box flexDirection="column" height={visibleRows}>
        {total === 0 ? (
          <Box paddingX={1}><Text color="gray">No images found (run a crawl)</Text></Box>
        ) : (
          shown.map((row, i) => {
            const isSelected = start + i === current;
            const cells = formatImageCells(row);
            const style = (color: string | undefined) => (isSelected ? { backgroundColor: 'blue', color: 'white' } : { color });
            return (
              <Box key={row.url} height={1}>
                {cell(urlWidth, cells.url, style(undefined))}
                {cell(STATUS_WIDTH, cells.status, style(statusColor(row)))}
                {cell(TYPE_WIDTH, cells.type, style(undefined))}
                {cell(SIZE_WIDTH, cells.size, style(undefined), true)}
                {cell(PAGES_WIDTH, cells.pages, style(undefined), true)}
                {cell(NO_ALT_WIDTH, cells.noAlt, style(row.noAlt > 0 ? 'yellow' : undefined), true)}
              </Box>
            );
          })
        )}
      </Box>
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        <Text wrap="truncate">{fullUrl || ' '}</Text>
        <Text color="gray" wrap="truncate">{detail || ' '}</Text>
      </Box>
    </Box>
  );
};
