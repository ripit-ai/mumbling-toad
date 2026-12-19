import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { CustomRow } from '../storage/custom.js';
import { sanitizeForTerminal } from '../utils.js';
import { truncateCell } from './table-window.js';
import { customCell, type CustomColumn } from './custom-view-model.js';

interface CustomViewProps {
    columns: readonly CustomColumn[];
    /** Rows matching the filter. */
    total: number;
    /** Rows with custom values, unfiltered. */
    overall: number;
    /** The filter's name for the title, when one is set. */
    filterLabel: string | null;
    getRows: (offset: number, limit: number) => CustomRow[];
    dataVersion: number;
    isFocused: boolean;
    width: number;
    height: number;
    /** Enter on a row: open its page. */
    onOpen: (url: string) => void;
}

const RULE_WIDTH = 20;
const MIN_URL_WIDTH = 30;
/** Title, column header with its border, the margin above the footer and the two footer lines. */
const CHROME_ROWS = 6;

const cellColor = (column: CustomColumn, value: string | number | undefined): string | undefined => {
    if (column.kind === 'extraction' || typeof value !== 'number') return undefined;
    const hit = column.kind === 'contains' ? value > 0 : value === 0;
    return hit ? 'green' : 'yellow';
};

/**
 * The `4` view: one row per page with custom values, the URL then one column per rule (←/→ scroll the rule
 * columns when they don't all fit). Only the visible window is read.
 */
export const CustomView: React.FC<CustomViewProps> = ({
    columns, total, overall, filterLabel, getRows, dataVersion, isFocused, width, height, onOpen,
}) => {
    const [selected, setSelected] = useState(0);
    const [scroll, setScroll] = useState(0);
    const [columnOffset, setColumnOffset] = useState(0);
    const visibleRows = Math.max(1, height - CHROME_ROWS);
    const current = Math.max(0, Math.min(selected, total - 1));
    const start = Math.max(0, Math.min(scroll, total - visibleRows));
    const fit = Math.max(1, Math.floor((width - MIN_URL_WIDTH) / RULE_WIDTH));
    const firstColumn = Math.max(0, Math.min(columnOffset, columns.length - fit));
    const shownColumns = columns.slice(firstColumn, firstColumn + fit);
    const urlWidth = Math.max(10, width - shownColumns.length * RULE_WIDTH);

    useEffect(() => {
        if (current < scroll) setScroll(current);
        else if (current >= scroll + visibleRows) setScroll(current - visibleRows + 1);
    }, [current, scroll, visibleRows]);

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
        else if (key.leftArrow) setColumnOffset(Math.max(0, firstColumn - 1));
        else if (key.rightArrow) setColumnOffset(Math.min(Math.max(0, columns.length - fit), firstColumn + 1));
        else if (key.return && currentRow) onOpen(currentRow.url);
    }, { isActive: isFocused });

    const cell = (w: number, text: string, props: React.ComponentProps<typeof Text> = {}) => (
        <Box width={w} paddingX={1}>
            <Text wrap="truncate" {...props}>{truncateCell(sanitizeForTerminal(text), w - 2)}</Text>
        </Box>
    );
    const title = filterLabel !== null
        ? `Custom · ${total} of ${overall} · ${filterLabel}`
        : total > 0 ? `Custom · ${total}` : 'Custom';
    const detail = currentRow
        ? columns.map((c) => `${c.name}: ${customCell(c, currentRow.values[c.name]) || '(none)'}`).join('  ·  ')
        : '';
    const more = columns.length > shownColumns.length ? `  ←/→ ${firstColumn + 1}–${firstColumn + shownColumns.length} of ${columns.length} rules` : '';

    return (
        <Box flexDirection="column" width={width} height={height} overflowY="hidden">
            <Box justifyContent="center">
                <Text bold underline={isFocused}>{title}</Text>
            </Box>
            <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
                {cell(urlWidth, 'URL', { bold: true })}
                {shownColumns.map((c) => <React.Fragment key={c.name}>{cell(RULE_WIDTH, c.name, { bold: true })}</React.Fragment>)}
            </Box>
            <Box flexDirection="column" height={visibleRows}>
                {columns.length === 0 ? (
                    <Box paddingX={1}>
                        <Text color="gray">No custom search or extraction rules. Add them in Options (o, then the Custom section) before a crawl.</Text>
                    </Box>
                ) : total === 0 ? (
                    <Box paddingX={1}><Text color="gray">{filterLabel !== null ? 'No pages match' : 'No custom values yet (run a crawl)'}</Text></Box>
                ) : (
                    shown.map((row, i) => {
                        const isSelected = start + i === current;
                        const style = (color: string | undefined) => (isSelected ? { backgroundColor: 'blue', color: 'white' } : { color });
                        return (
                            <Box key={row.url} height={1}>
                                {cell(urlWidth, row.url, style(undefined))}
                                {shownColumns.map((c) => (
                                    <React.Fragment key={c.name}>
                                        {cell(RULE_WIDTH, customCell(c, row.values[c.name]), style(cellColor(c, row.values[c.name])))}
                                    </React.Fragment>
                                ))}
                            </Box>
                        );
                    })
                )}
            </Box>
            <Box marginTop={1} flexDirection="column" paddingX={1}>
                <Text wrap="truncate">{sanitizeForTerminal(currentRow?.url ?? ' ')}</Text>
                <Text color="gray" wrap="truncate">{sanitizeForTerminal(detail) || ' '}{more}</Text>
            </Box>
        </Box>
    );
};
