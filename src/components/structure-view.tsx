import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { truncateCell } from './table-window.js';
import {
  formatStructureCells, shareBar, startOpen, structureFooter, structureRows, visibleColumns, type ReadFolder, type StructureColumn,
} from './structure-view-model.js';

/** What the view remembers of a session while another view shows. */
export interface StructureMemory {
  /** The open folders; null until the first folders are known. */
  open: ReadonlySet<string> | null;
  selected: { key: string | undefined; index: number };
  scroll: number;
  /** What `read` gave, by folder, and how long that took altogether. */
  cache: { read: ReadFolder; folders: Map<string | null, ReturnType<ReadFolder>>; ms: number } | null;
}
export const newStructureMemory = (): StructureMemory => ({ open: null, selected: { key: undefined, index: 0 }, scroll: 0, cache: null });

interface StructureViewProps {
  /** What a folder holds. A new function means the counts may have changed. */
  read: ReadFolder;
  memory: StructureMemory;
  isFocused: boolean;
  width: number;
  height: number;
  /** Enter on a folder: show its pages. */
  onDrill: (folder: string) => void;
  /** Enter on a page. */
  onOpen: (url: string) => void;
}

const BAR_WIDTH = 10;
const COLUMNS: Record<StructureColumn, { label: string; width: number }> = {
  share: { label: 'Share', width: BAR_WIDTH + 2 },
  urls: { label: 'URLs', width: 10 },
  indexable: { label: 'Indexable', width: 11 },
  issues: { label: 'Issues', width: 10 },
  warnings: { label: 'Warnings', width: 10 },
};
/** Title, column header with its border, the margin above the footer and the two footer lines. */
const CHROME_ROWS = 6;

/** The `6` view: the crawled URLs as folders. Only the folders that are open are read. */
export const StructureView: React.FC<StructureViewProps> = ({ read, memory, isFocused, width, height, onDrill, onOpen }) => {
  const [open, setOpen] = useState(memory.open);
  const [selected, setSelected] = useState(memory.selected);
  const [scroll, setScroll] = useState(memory.scroll);

  // Each folder is read once per version of the data, also when another view showed in between.
  const cached = useMemo<ReadFolder>(() => {
    if (memory.cache?.read !== read) memory.cache = { read, folders: new Map(), ms: 0 };
    const { cache } = memory;
    return (folder) => {
      let found = cache.folders.get(folder);
      if (!found) {
        const started = performance.now();
        cache.folders.set(folder, (found = read(folder)));
        cache.ms += performance.now() - started;
      }
      return found;
    };
  }, [read, memory]);
  const shownOpen = useMemo(() => open ?? startOpen(cached(null).entries), [open, cached]);
  const rows = useMemo(() => structureRows(cached, shownOpen), [cached, shownOpen]);
  // Settled with the first folders: a second origin found later must not close the first.
  useEffect(() => {
    if (open === null && rows.length > 0) setOpen(shownOpen);
  }, [open, rows, shownOpen]);

  // Folders move as their counts grow: the selection follows its row, or stays in place when the row is gone.
  const found = rows.findIndex((r) => r.key === selected.key);
  const current = found >= 0 ? found : Math.max(0, Math.min(selected.index, rows.length - 1));
  const row = rows[current];
  useEffect(() => {
    if (row && (row.key !== selected.key || current !== selected.index)) setSelected({ key: row.key, index: current });
  }, [row, current, selected]);

  const visibleRows = Math.max(1, height - CHROME_ROWS);
  useEffect(() => {
    if (current < scroll) setScroll(current);
    else if (current >= scroll + visibleRows) setScroll(current - visibleRows + 1);
  }, [current, scroll, visibleRows]);
  useEffect(() => {
    Object.assign(memory, { open, selected, scroll });
  }, [memory, open, selected, scroll]);

  const toggle = (folder: string) => {
    const next = new Set(shownOpen);
    if (!next.delete(folder)) next.add(folder);
    setOpen(next);
  };
  useInput((input, key) => {
    const select = (index: number) => {
      const to = Math.max(0, Math.min(index, rows.length - 1));
      if (rows[to]) setSelected({ key: rows[to].key, index: to });
    };
    const page = Math.max(1, visibleRows - 1);
    if (key.upArrow) select(current - 1);
    else if (key.downArrow) select(current + 1);
    else if (key.pageUp) select(current - page);
    else if (key.pageDown) select(current + page);
    else if (key.home) select(0);
    else if (key.end) select(rows.length - 1);
    if (!row) return;
    const folder = row.kind === 'entry' && row.entry.isFolder ? row.entry.url : null;
    if (key.return) {
      if (row.kind === 'more') onDrill(row.parent);
      else if (folder !== null) onDrill(folder);
      else onOpen(row.entry.url);
    } else if (input === ' ' && folder !== null) {
      toggle(folder);
    } else if (key.rightArrow && folder !== null) {
      if (row.kind === 'entry' && row.open) select(current + 1);
      else toggle(folder);
    } else if (key.leftArrow) {
      if (row.kind === 'entry' && row.open) toggle(row.entry.url);
      else if (row.parent !== null) select(rows.findIndex((r) => r.key === `folder ${row.parent}`));
    }
  }, { isActive: isFocused });

  const columns = visibleColumns(width);
  const nameWidth = Math.max(10, width - columns.reduce((n, c) => n + COLUMNS[c].width, 0));
  const start = Math.max(0, Math.min(scroll, rows.length - visibleRows));
  const [url, hint] = structureFooter(row);
  const cell = (key: string, w: number, text: string, props: React.ComponentProps<typeof Text> = {}, right = false) => (
    <Box key={key} width={w} paddingX={1} justifyContent={right ? 'flex-end' : 'flex-start'}>
      <Text wrap="truncate" {...props}>{truncateCell(text, w - 2)}</Text>
    </Box>
  );

  return (
    <Box flexDirection="column" width={width} height={height} overflowY="hidden">
      <Box justifyContent="center">
        <Text bold underline={isFocused}>Structure</Text>
      </Box>
      <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
        {cell('name', nameWidth, 'Folder', { bold: true })}
        {columns.map((c) => cell(c, COLUMNS[c].width, COLUMNS[c].label, { bold: true }, c !== 'share'))}
      </Box>
      <Box flexDirection="column" height={visibleRows}>
        {rows.length === 0 ? (
          <Box paddingX={1}><Text color="gray">No pages yet (run a crawl)</Text></Box>
        ) : (
          rows.slice(start, start + visibleRows).map((r, i) => {
            const isSelected = start + i === current;
            const cells = formatStructureCells(r);
            const style = (color?: string) => (isSelected ? { backgroundColor: 'blue', color: 'white' } : { color });
            const entry = r.kind === 'entry' ? r.entry : null;
            return (
              <Box key={r.key} height={1}>
                {cell('name', nameWidth, cells.name, style(entry ? (entry.isFolder ? 'cyan' : undefined) : 'gray'))}
                {columns.map((c) => (c === 'share'
                  ? cell(c, COLUMNS[c].width, r.kind === 'entry' ? shareBar(r.share, BAR_WIDTH) : '', style('cyan'))
                  : cell(c, COLUMNS[c].width, cells[c], style(
                    c === 'issues' && entry && entry.issues > 0 ? 'red' : c === 'warnings' && entry && entry.warnings > 0 ? 'yellow' : undefined), true)))}
              </Box>
            );
          })
        )}
      </Box>
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        <Text wrap="truncate">{url || ' '}</Text>
        <Text color="gray" wrap="truncate">{hint || ' '}</Text>
      </Box>
    </Box>
  );
};
