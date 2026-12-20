import React from 'react';
import { Box, Text } from 'ink';
import type { PageQuery } from '../storage/page-query.js';
import { sanitizeForTerminal } from '../utils.js';
import { filterChain, sortLabel, type View } from './view-state.js';

const TABS: readonly { view: View; label: string }[] = [
  { view: 'pages', label: '[1] Pages' },
  { view: 'issues', label: '[2] Issues' },
  { view: 'images', label: '[3] Images' },
  { view: 'custom', label: '[4] Custom' },
  { view: 'compare', label: '[5] Compare' },
  { view: 'structure', label: '[6] Structure' },
];
const TAB_GAP = 2;

const CLEAR_HINT = '  x clear';

const cut = (text: string, room: number): string => {
  const chars = Array.from(text);
  return chars.length <= room ? text : `${chars.slice(0, Math.max(0, room - 1)).join('')}…`;
};

/**
 * The right side of the tab line: `filter: a · b  sort: Title ↓  x clear`, each part only when there is one, cut to
 * `room` columns: the key's hint goes last, as it is the way out of a filter. Sanitized.
 */
export function tabLineStatus(query: PageQuery, issueTitle: (id: string) => string, room = Infinity): string {
  const chain = filterChain(query, issueTitle);
  const sort = sortLabel(query);
  const parts: string[] = [];
  if (chain.length > 0) parts.push(`filter: ${chain.join(' · ')}`);
  if (sort) parts.push(`sort: ${sort}`);
  const text = sanitizeForTerminal(parts.join('  '));
  // `x` clears filters, not the sort: only offered when there is a filter.
  if (chain.length === 0 || room < 2 * CLEAR_HINT.length) return cut(text, room);
  return cut(text, room - CLEAR_HINT.length) + CLEAR_HINT;
}

interface TabLineProps {
  view: View;
  query: PageQuery;
  width: number;
  issueTitle: (id: string) => string;
}

/** One row: `[1] Pages  [2] Issues  [3] Images` (active view inverse), with the filter chain and sort right-aligned. */
export const TabLine: React.FC<TabLineProps> = ({ view, query, width, issueTitle }) => {
  const tabsWidth = TABS.reduce((n, t) => n + t.label.length, 0) + TAB_GAP * TABS.length;
  const room = Math.max(0, width - tabsWidth - 1);
  return (
    <Box width={width} height={1} justifyContent="space-between">
      <Box>
        {TABS.map((t) => (
          <Box key={t.view} marginRight={TAB_GAP}>
            <Text inverse={t.view === view} bold={t.view === view}>{t.label}</Text>
          </Box>
        ))}
      </Box>
      <Text color="cyan" wrap="truncate">{tabLineStatus(query, issueTitle, room)}</Text>
    </Box>
  );
};
