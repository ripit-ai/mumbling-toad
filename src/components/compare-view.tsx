import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { CompareKind, CompareRow } from '../storage/compare.js';
import { sanitizeForTerminal } from '../utils.js';
import { truncateCell } from './table-window.js';

interface CompareViewProps {
    /** `Compared with #12: ...`, or null before a baseline is chosen. */
    header: string | null;
    kind: CompareKind;
    kindLabel: string;
    total: number;
    getRows: (offset: number, limit: number) => CompareRow[];
    dataVersion: number;
    isFocused: boolean;
    width: number;
    height: number;
    /** Enter on a row: open the URL's page in the current session (when it has one). */
    onOpen: (url: string) => void;
}

const CHANGE_WIDTH = 11;
const PRIORITY_WIDTH = 10;
/** Title, kind line, column header with its border, the margin above the footer and the two footer lines. */
const CHROME_ROWS = 7;

const KIND_COLOR: Record<CompareRow['kind'], string> = {
    added: 'green', removed: 'red', changed: 'yellow', 'new-issue': 'red', 'fixed-issue': 'green',
};
const PRIORITY_COLOR: Record<string, string> = { high: 'red', medium: 'yellow', low: 'gray' };

/** The `5` view: the comparison with a baseline session, one kind of row at a time (`F` chooses). */
export const CompareView: React.FC<CompareViewProps> = ({
    header, kind, kindLabel, total, getRows, dataVersion, isFocused, width, height, onOpen,
}) => {
    const [selected, setSelected] = useState(0);
    const [scroll, setScroll] = useState(0);
    const visibleRows = Math.max(1, height - CHROME_ROWS);
    const current = Math.max(0, Math.min(selected, total - 1));
    const start = Math.max(0, Math.min(scroll, total - visibleRows));
    const issueRows = kind === 'new-issues' || kind === 'fixed-issues';

    useEffect(() => {
        setSelected(0);
        setScroll(0);
    }, [kind]);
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
        else if (key.return && currentRow) onOpen(currentRow.url);
    }, { isActive: isFocused });

    const secondWidth = issueRows ? Math.min(40, Math.floor(width * 0.35)) : CHANGE_WIDTH;
    const thirdWidth = issueRows ? PRIORITY_WIDTH : Math.max(20, Math.floor(width * 0.4));
    const urlWidth = Math.max(10, width - secondWidth - thirdWidth);
    const cell = (w: number, text: string, props: React.ComponentProps<typeof Text> = {}) => (
        <Box width={w} paddingX={1}>
            <Text wrap="truncate" {...props}>{truncateCell(sanitizeForTerminal(text), w - 2)}</Text>
        </Box>
    );

    return (
        <Box flexDirection="column" width={width} height={height} overflowY="hidden">
            <Box justifyContent="center">
                <Text bold underline={isFocused} wrap="truncate">{header ?? 'Compare'}</Text>
            </Box>
            <Box paddingX={1}>
                <Text color="cyan" wrap="truncate">{`${kindLabel} · ${total}   (F: show, e: export, C: another session)`}</Text>
            </Box>
            <Box borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={isFocused ? 'cyan' : 'gray'}>
                {cell(urlWidth, 'URL', { bold: true })}
                {cell(secondWidth, issueRows ? 'Issue' : 'Change', { bold: true })}
                {cell(thirdWidth, issueRows ? 'Priority' : 'Details', { bold: true })}
            </Box>
            <Box flexDirection="column" height={visibleRows}>
                {header === null ? (
                    <Box paddingX={1}><Text color="gray">Press C to choose a session to compare with.</Text></Box>
                ) : total === 0 ? (
                    <Box paddingX={1}><Text color="gray">Nothing here: no {kindLabel.toLowerCase()}.</Text></Box>
                ) : (
                    shown.map((row, i) => {
                        const isSelected = start + i === current;
                        const style = (color: string | undefined) => (isSelected ? { backgroundColor: 'blue', color: 'white' } : { color });
                        return (
                            <Box key={`${row.kind} ${row.url} ${row.issueId ?? ''}`} height={1}>
                                {cell(urlWidth, row.url, style(undefined))}
                                {issueRows
                                    ? cell(secondWidth, row.issueTitle ?? '', style(KIND_COLOR[row.kind]))
                                    : cell(secondWidth, row.kind, style(KIND_COLOR[row.kind]))}
                                {issueRows
                                    ? cell(thirdWidth, row.priority ?? '', style(PRIORITY_COLOR[row.priority ?? '']))
                                    : cell(thirdWidth, row.details, style(undefined))}
                            </Box>
                        );
                    })
                )}
            </Box>
            <Box marginTop={1} flexDirection="column" paddingX={1}>
                <Text wrap="truncate">{sanitizeForTerminal(currentRow?.url ?? ' ')}</Text>
                <Text color="gray" wrap="truncate">{sanitizeForTerminal(currentRow ? (currentRow.details || currentRow.kind) : ' ')}</Text>
            </Box>
        </Box>
    );
};
