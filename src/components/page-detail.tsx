import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { PageData } from '../crawler/types.js';
import type { Store } from '../storage/store.js';
import { formatDepthCell, formatStatusCell, truncateCell } from './table-window.js';
import { formatLinkCells, LINK_PAGE_SIZE, nextDetailSection, type DetailSection } from './detail-sections.js';
import { sanitizeForTerminal } from '../utils.js';

interface PageDetailProps {
  page: PageData;
  onClose: () => void;
  isActive: boolean;
  store: Store;
  sessionId: number;
  /** Open another page's detail (Enter on a link row whose URL was crawled). */
  onOpen: (page: PageData) => void;
}

interface DetailField {
  label: string;
  value: string;
  color?: string;
}

export function buildFields(page: PageData): DetailField[] {
  const code = page.statusCode;
  const statusColor = code === null
    ? (page.fetchStatus === 'blocked-robots' ? 'yellow' : 'red')
    : code >= 200 && code < 300
      ? 'green'
      : code >= 300 && code < 400
        ? 'yellow'
        : 'red';

  const fields: DetailField[] = [
    { label: 'URL', value: page.url },
    { label: 'Final URL', value: page.finalUrl },
    { label: 'Status', value: formatStatusCell(page), color: statusColor },
    { label: 'Fetch Status', value: page.fetchStatus },
    ...(page.errorMessage ? [{ label: 'Error', value: page.errorMessage, color: 'red' as const }] : []),
    { label: 'Title', value: page.title || '(empty)' },
    { label: 'H1', value: page.h1 || '(empty)' },
    { label: 'Meta Description', value: page.metaDescription || '(empty)' },
    { label: 'Redirect To', value: page.redirectUrl ?? '(none)' },
    { label: 'Redirect Type', value: page.redirectType ?? '(none)' },
    { label: 'Canonical', value: page.canonical || '(none)' },
    { label: 'Indexable', value: page.isIndexable ? 'Yes' : 'No', color: page.isIndexable ? 'green' : 'red' },
    ...page.indexabilityReasons.map((reason, i) => ({
      label: i === 0 ? 'Reasons' : '',
      value: reason,
      color: 'yellow' as const,
    })),
    { label: 'Crawl Depth', value: formatDepthCell(page) },
    { label: 'Word Count', value: String(page.wordCount) },
    { label: 'Response Time', value: `${page.responseTimeMs}ms` },
    { label: 'Content Type', value: page.contentType || '(none)' },
  ];
  // Values come from crawled pages, which can carry ESC/OSC sequences.
  return fields.map((f) => ({ ...f, value: sanitizeForTerminal(f.value) }));
}

const LABEL_WIDTH = 20;

const SECTION_TITLES: Record<DetailSection, string> = { fields: 'Fields', inlinks: 'Inlinks', outlinks: 'Outlinks' };
const URL_WIDTH = 60;
const ANCHOR_WIDTH = 30;
const REL_WIDTH = 16;

export const PageDetail: React.FC<PageDetailProps> = ({ page, onClose, isActive, store, sessionId, onOpen }) => {
  const [section, setSection] = useState<DetailSection>('fields');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState('');

  const listSection = section === 'fields' ? null : section;
  // One page of rows and the total: the lists never load every edge of a page.
  const total = useMemo(() => {
    if (!listSection) return 0;
    return listSection === 'inlinks'
      ? store.links.countInlinks(sessionId, page.url)
      : store.links.countOutlinks(sessionId, page.url);
  }, [store, sessionId, page.url, listSection]);
  const rows = useMemo(() => {
    if (!listSection) return [];
    return listSection === 'inlinks'
      ? store.links.inlinks(sessionId, page.url, offset, LINK_PAGE_SIZE)
      : store.links.outlinks(sessionId, page.url, offset, LINK_PAGE_SIZE);
  }, [store, sessionId, page.url, listSection, offset]);

  const switchSection = (dir: 1 | -1) => {
    setSection(nextDetailSection(section, dir));
    setOffset(0);
    setSelected(0);
    setStatus('');
  };

  /** Move the selection to absolute row `index` (clamped), paging when it leaves the current page. */
  const select = (index: number) => {
    if (total === 0) return;
    const target = Math.max(0, Math.min(index, total - 1));
    setOffset(Math.floor(target / LINK_PAGE_SIZE) * LINK_PAGE_SIZE);
    setSelected(target % LINK_PAGE_SIZE);
    setStatus('');
  };

  useInput((_input, key) => {
    if (!isActive) return;
    if (key.tab) {
      switchSection(key.shift ? -1 : 1);
      return;
    }
    if (key.escape || (key.return && !listSection)) {
      onClose();
      return;
    }
    if (!listSection) return;
    const current = offset + selected;
    if (key.upArrow) select(current - 1);
    else if (key.downArrow) select(current + 1);
    else if (key.pageUp) select(current - LINK_PAGE_SIZE);
    else if (key.pageDown) select(current + LINK_PAGE_SIZE);
    else if (key.return) {
      const row = rows[selected];
      if (!row) return;
      const url = listSection === 'inlinks' ? row.fromUrl : row.toUrl;
      const found = store.pages.getByUrl(sessionId, url);
      if (found) onOpen(found);
      else setStatus('Not crawled');
    }
  }, { isActive });

  return (
    <Box
      width="100%"
      height="100%"
      borderStyle="single"
      borderColor="cyan"
      flexDirection="column"
      paddingX={2}
      paddingY={1}
    >
      <Box marginBottom={1} justifyContent="center">
        <Text bold color="cyan">Page Details</Text>
      </Box>

      <Box marginBottom={1} flexDirection="row">
        {(['fields', 'inlinks', 'outlinks'] as const).map((s) => (
          <Box key={s} marginRight={2}>
            <Text bold={s === section} color={s === section ? 'cyan' : 'gray'} inverse={s === section}>
              {` ${SECTION_TITLES[s]} `}
            </Text>
          </Box>
        ))}
      </Box>

      {listSection ? (
        <LinkList section={listSection} rows={rows} selected={selected} offset={offset} total={total} />
      ) : (
        <FieldList page={page} />
      )}

      {status ? (
        <Box marginTop={1}>
          <Text color="yellow">{status}</Text>
        </Box>
      ) : null}

      <Box marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
        <Text color="gray">
          {listSection
            ? 'Tab/Shift+Tab: Section  ↑/↓ PgUp/PgDn: Move  Enter: Open  Escape: Close'
            : 'Tab/Shift+Tab: Section  Escape/Enter: Close'}
        </Text>
      </Box>
    </Box>
  );
};

const FieldList: React.FC<{ page: PageData }> = ({ page }) => (
  <Box flexDirection="column">
    {buildFields(page).map((field, i) => (
      <Box key={`${i}-${field.label}`} flexDirection="row">
        <Box width={LABEL_WIDTH}>
          <Text bold>{field.label ? `${field.label}:` : ''}</Text>
        </Box>
        <Box flexShrink={1}>
          <Text color={field.color} wrap="truncate">{field.value}</Text>
        </Box>
      </Box>
    ))}
  </Box>
);

interface LinkListProps {
  section: 'inlinks' | 'outlinks';
  rows: ReturnType<Store['links']['outlinks']>;
  selected: number;
  offset: number;
  total: number;
}

const LinkList: React.FC<LinkListProps> = ({ section, rows, selected, offset, total }) => {
  if (total === 0) return <Text color="gray">{section === 'inlinks' ? 'No inlinks' : 'No outlinks'}</Text>;
  const header = (
    <Box flexDirection="row">
      <Box width={URL_WIDTH + 1}><Text bold>{section === 'inlinks' ? 'From URL' : 'To URL'}</Text></Box>
      <Box width={ANCHOR_WIDTH + 1}><Text bold>Anchor</Text></Box>
      <Box width={REL_WIDTH + 1}><Text bold>Rel</Text></Box>
      {section === 'outlinks' ? <Box width={4}><Text bold>Int</Text></Box> : null}
    </Box>
  );
  return (
    <Box flexDirection="column">
      {header}
      {rows.map((row, i) => {
        const cells = formatLinkCells(row, section);
        const isSelected = i === selected;
        return (
          <Box key={offset + i} flexDirection="row">
            <Box width={URL_WIDTH + 1}><Text inverse={isSelected} wrap="truncate">{truncateCell(cells.url, URL_WIDTH)}</Text></Box>
            <Box width={ANCHOR_WIDTH + 1}><Text wrap="truncate">{truncateCell(cells.anchor, ANCHOR_WIDTH)}</Text></Box>
            <Box width={REL_WIDTH + 1}><Text wrap="truncate">{truncateCell(cells.rel, REL_WIDTH)}</Text></Box>
            {cells.scope ? <Box width={4}><Text color={cells.scope === 'int' ? 'green' : 'yellow'}>{cells.scope}</Text></Box> : null}
          </Box>
        );
      })}
      <Text color="gray">{`${offset + 1}–${offset + rows.length} of ${total}`}</Text>
    </Box>
  );
};
