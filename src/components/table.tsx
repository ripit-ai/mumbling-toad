import React, { useState, useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import type { PageData } from '../crawler/types.js';
import { COLUMN_DEFINITIONS } from '../constants.js';
import { computeScrollbar } from '../scrollbar.js';
import { formatCellText, formatDepthCell, formatStatusCell, windowRange } from './table-window.js';

export { formatStatusCell, windowRange };

/**
 * At most one window read per this many milliseconds. A sorted or filtered window costs tens of milliseconds
 * at 100k rows; while an arrow key is held, the key presses queued during one read are applied together and
 * only the latest window is read.
 */
const WINDOW_FETCH_DELAY_MS = 30;

export interface TableProps {
  /** Total number of rows (in the session, or matching the query). */
  total: number;
  /** Reads one window of rows (in the view's order). Only the visible window is ever requested. */
  getRows: (offset: number, limit: number) => PageData[];
  /** Bumped when new rows were written (the app throttles it for costly queries), so the visible window is re-read. */
  dataVersion: number;
  isFocused: boolean;
  /** Total width available to the table, in columns. */
  width: number;
  availableHeight?: number;
  onSelect?: (page: PageData) => void;
  /** Replaces the "Crawled Pages" title line. */
  header?: React.ReactNode;
  /**
   * False when new rows don't land at the end (a sorted view): follow is off, `f` does nothing, `G` jumps
   * without following, and the footer says so. Default true.
   */
  followAllowed?: boolean;
}

export interface TableHandle {
  adjustScroll: (delta: number) => void;
}

export const Table = forwardRef<TableHandle, TableProps>(function Table({ total, getRows, dataVersion, isFocused, width, availableHeight, onSelect, header, followAllowed = true }, ref) {
  const terminal = useTerminalSize();
  const [selectedRowIndex, setSelectedRowIndex] = useState(0);
  const [columnOffset, setColumnOffset] = useState(0);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [followWanted, setFollowWanted] = useState(true);
  const autoFollow = followWanted && followAllowed;

  const TABLE_HEIGHT = availableHeight !== undefined ? availableHeight : (terminal.rows !== undefined ? terminal.rows - 6 : 20);
  const VISIBLE_ROWS = Math.max(1, TABLE_HEIGHT - 5);
  const TABLE_WIDTH = width;
  const SCROLLBAR_WIDTH = 1;

  const urlColDef = COLUMN_DEFINITIONS.find(c => c.priority === 1)!;
  const otherCols = COLUMN_DEFINITIONS.filter(c => c.priority !== 1);
  
  const contentWidth = TABLE_WIDTH - (total > VISIBLE_ROWS ? SCROLLBAR_WIDTH : 0);
  const availableForOthers = Math.max(0, contentWidth - urlColDef.minWidth);
  let usedByOthers = 0;
  const visibleOtherCols = [];
  let hasHiddenRight = false;

  const availableOtherCols = otherCols.slice(columnOffset);
  const hasHiddenLeft = columnOffset > 0;

  for (const col of availableOtherCols) {
    if (usedByOthers + col.minWidth <= availableForOthers) {
      visibleOtherCols.push(col);
      usedByOthers += col.minWidth;
    } else {
      hasHiddenRight = true;
      break;
    }
  }

  // URL column expands to fill whatever space the other columns don't use
  const urlColWidth = Math.max(urlColDef.minWidth, contentWidth - usedByOthers);
  const urlCol = { ...urlColDef, minWidth: urlColWidth };
  const visibleColumns = [urlCol, ...visibleOtherCols];

  // Only the visible window is read from the store; re-read when it moves or new rows are written.
  const { offset, limit } = windowRange(total, scrollOffset, VISIBLE_ROWS);
  // The first window is read at once. Later requests are coalesced: one read at most every
  // WINDOW_FETCH_DELAY_MS, of the latest window asked for (a held key never starves it). Until then the
  // previous window stays on screen at its own offset.
  const [fetched, setFetched] = useState(() => ({ offset, pages: limit > 0 ? getRows(offset, limit) : [] }));
  const latestRequest = useRef({ offset, limit, getRows });
  latestRequest.current = { offset, limit, getRows };
  const fetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // dataVersion signals new data; getRows changes identity when the session or query changes.
  const mounted = useRef(false);
  useEffect(() => {
    // The first window was read by useState above.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (fetchTimer.current) return;
    fetchTimer.current = setTimeout(() => {
      fetchTimer.current = null;
      const { offset: o, limit: l, getRows: read } = latestRequest.current;
      setFetched({ offset: o, pages: l > 0 ? read(o, l) : [] });
    }, WINDOW_FETCH_DELAY_MS);
  }, [offset, limit, dataVersion, getRows]);
  useEffect(() => () => {
    if (fetchTimer.current) clearTimeout(fetchTimer.current);
  }, []);
  const visiblePages = fetched.pages;
  const shownOffset = fetched.offset;

  useInput((input, key) => {
    if (!isFocused) return;

    if (key.upArrow) {
      setFollowWanted(false);
      setSelectedRowIndex(prev => Math.max(0, prev - 1));
    }
    else if (key.downArrow) {
      setSelectedRowIndex(prev => {
        const next = Math.min(total - 1, prev + 1);
        if (next >= total - 1) setFollowWanted(true);
        return next;
      });
    }
    else if (key.leftArrow) {
      setColumnOffset(prev => Math.max(0, prev - 1));
    }
    else if (key.rightArrow) {
      if (hasHiddenRight) {
        setColumnOffset(prev => prev + 1);
      }
    }
    else if (input === 'g') {
      setFollowWanted(false);
      setSelectedRowIndex(0);
    }
    else if (input === 'G') {
      setFollowWanted(followAllowed);
      setSelectedRowIndex(total - 1);
    }
    else if (input === 'f' && followAllowed && !autoFollow) {
      setFollowWanted(true);
      setSelectedRowIndex(total - 1);
    }
    else if (key.return && onSelect) {
      const page = visiblePages[selectedRowIndex - shownOffset];
      if (page) onSelect(page);
    }
  }, { isActive: isFocused });

  useEffect(() => {
    if (selectedRowIndex < scrollOffset) {
      setScrollOffset(selectedRowIndex);
    } else if (selectedRowIndex >= scrollOffset + VISIBLE_ROWS) {
      setScrollOffset(selectedRowIndex - VISIBLE_ROWS + 1);
    }
  }, [selectedRowIndex, scrollOffset, VISIBLE_ROWS]);

  // Auto-follow: snap to bottom when new pages arrive
  useEffect(() => {
    if (autoFollow && total > 0) {
      setSelectedRowIndex(total - 1);
    }
  }, [autoFollow, total]);

  useImperativeHandle(ref, () => ({
    adjustScroll: (delta: number) => {
      if (delta < 0) setFollowWanted(false);
      setSelectedRowIndex(prev => {
        const next = Math.max(0, Math.min(total - 1, prev + delta));
        if (next >= total - 1) setFollowWanted(true);
        return next;
      });
    }
  }), [total]);

  const renderCell = (page: PageData, colKey: string, width: number, isSelected: boolean) => {
    let content: React.ReactNode;
    const val = page[colKey as keyof PageData];

    const bg = isSelected ? 'blue' : undefined;
    const textProps: { backgroundColor?: string; color?: string } = { backgroundColor: bg };

    if (isSelected) {
       textProps.color = 'white';
    }

    switch (colKey) {
      case 'statusCode': {
        const code = page.statusCode;
        if (!isSelected) {
            if (code === null) textProps.color = page.fetchStatus === 'blocked-robots' ? 'yellow' : 'red';
            else if (code >= 200 && code < 300) textProps.color = 'green';
            else if (code >= 300 && code < 400) textProps.color = 'yellow';
            else if (code >= 400) textProps.color = 'red';
            else textProps.color = 'white';
        }
        content = <Text {...textProps} wrap="truncate">{formatStatusCell(page)}</Text>;
        break;
      }
      case 'crawlDepth': {
        content = <Text {...textProps} wrap="truncate">{formatDepthCell(page)}</Text>;
        break;
      }
      case 'isIndexable': {
        const text = val ? 'Yes' : 'No';
        if (!isSelected) {
            textProps.color = val ? 'green' : 'red';
        }
        content = <Text {...textProps} wrap="truncate">{text}</Text>;
        break;
      }
      default:
        content = <Text {...textProps} wrap="truncate">{formatCellText(page, colKey, width)}</Text>;
    }

     return (
       <Box width={width} key={colKey} paddingX={1}>
          {content}
        </Box>
      );
  };


  const emptyRows = Math.max(0, VISIBLE_ROWS - visiblePages.length);
  const showScrollbar = total > VISIBLE_ROWS;

  return (
    <Box flexDirection="column" width={TABLE_WIDTH} height={TABLE_HEIGHT} overflowY="hidden">
       {header ?? (
         <Box justifyContent="center">
           <Text bold underline={isFocused}>Crawled Pages</Text>
         </Box>
       )}
       <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
          <Box flexGrow={1}>
            {visibleColumns.map(col => (
              <Box key={col.key} width={col.minWidth} paddingX={1}>
                <Text bold>{col.label}</Text>
              </Box>
            ))}
          </Box>
          {showScrollbar && <Box width={SCROLLBAR_WIDTH}></Box>}
        </Box>

       {visiblePages.map((page, idx) => {
         const globalIndex = shownOffset + idx;
         const isSelected = globalIndex === selectedRowIndex;
         
         return (
            <Box key={page.seq} height={1}>
             <Box flexGrow={1}>
               {visibleColumns.map(col => renderCell(page, col.key, col.minWidth, isSelected))}
             </Box>
             {showScrollbar && (
               <Box width={SCROLLBAR_WIDTH}>
                 {(() => {
                   const scrollbar = computeScrollbar({
                     totalRows: total,
                     visibleRows: VISIBLE_ROWS,
                     scrollOffset: shownOffset,
                     trackHeight: VISIBLE_ROWS
                   });
                   const char = idx >= scrollbar.thumbStart && idx < scrollbar.thumbEnd ? '█' : '░';
                   return <Text color="gray">{char}</Text>;
                 })()}
               </Box>
             )}
           </Box>
         );
       })}

       {Array.from({ length: emptyRows }).map((_, i) => (
         <Box key={`empty-${i}`} height={1}>
           <Box flexGrow={1} />
           {showScrollbar && <Box width={SCROLLBAR_WIDTH}></Box>}
         </Box>
       ))}

      <Box marginTop={1} justifyContent="space-between">
        <Text dimColor>
          {hasHiddenLeft ? '◄ ' : '  '}
          {visiblePages.length > 0 ? `${offset + 1}-${Math.min(total, offset + VISIBLE_ROWS)} of ${total}` : 'No pages'}
          {hasHiddenRight ? ' ►' : '  '}
        </Text>
        {!followAllowed
          ? <Text dimColor>Follow off (sorted)</Text>
          : autoFollow ? <Text color="cyan">⬇ Following</Text> : <Text dimColor>f Follow</Text>}
      </Box>
    </Box>
  );
});
