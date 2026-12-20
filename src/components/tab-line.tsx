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

/** The right side of the tab line: `filter: a · b  sort: Title ↓  x clear`, each part only when there is one. Sanitized. */
export function tabLineStatus(query: PageQuery, issueTitle: (id: string) => string): string {
  const chain = filterChain(query, issueTitle);
  const sort = sortLabel(query);
  const parts: string[] = [];
  if (chain.length > 0) parts.push(`filter: ${chain.join(' · ')}`);
  if (sort) parts.push(`sort: ${sort}`);
  // `x` clears filters, not the sort: only offered when there is a filter.
  if (chain.length > 0) parts.push('x clear');
  return sanitizeForTerminal(parts.join('  '));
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
  let status = Array.from(tabLineStatus(query, issueTitle));
  if (status.length > room) status = [...status.slice(0, Math.max(0, room - 1)), '…'];
  return (
    <Box width={width} height={1} justifyContent="space-between">
      <Box>
        {TABS.map((t) => (
          <Box key={t.view} marginRight={TAB_GAP}>
            <Text inverse={t.view === view} bold={t.view === view}>{t.label}</Text>
          </Box>
        ))}
      </Box>
      <Text color="cyan" wrap="truncate">{status.join('')}</Text>
    </Box>
  );
};
