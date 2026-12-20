import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { AccessibilityResult, SpellingResult, PageData, SocialTags } from '../crawler/types.js';
import { accessibilityIssueId } from '../analysis/issues/accessibility.js';
import { ISSUE_BY_ID } from '../analysis/issues/registry.js';
import { countOf } from '../analysis/issues/types.js';
import type { Store } from '../storage/store.js';
import { formatDepthCell, formatStatusCell, truncateCell } from './table-window.js';
import {
  chainHopLines, fieldScrollFooter, fieldViewHeight, fieldWindow, formatLinkCells, issueLines, linkFooter, linkPageSize,
  listPosition, nextDetailSection, SECTIONS, type DetailSection,
} from './detail-sections.js';
import { formatSize, sanitizeForTerminal } from '../utils.js';
import { openInViewer, openScreenshot, screenshotToOpen } from '../viewer.js';
import { getChainFor, type RedirectChain } from '../analysis/redirect-chains.js';

interface PageDetailProps {
  page: PageData;
  onClose: () => void;
  isActive: boolean;
  store: Store;
  sessionId: number;
  /** Open another page's detail (Enter on a link row whose URL was crawled). */
  onOpen: (page: PageData) => void;
  /** Terminal rows available: the lists page and the fields scroll to fit. */
  height: number;
}

interface DetailField {
  label: string;
  value: string;
  color?: string;
}

/** Summary line of a redirect chain: hop count, then its final status (or loop) and whether it is temporary. */
function chainSummary(chain: RedirectChain): string {
  const parts = [`${chain.hops} ${chain.hops === 1 ? 'hop' : 'hops'}`];
  if (chain.isLoop) parts.push('loop');
  else parts.push(`final ${chain.finalStatusCode ?? 'not crawled'}`);
  if (chain.hasTemporary) parts.push('temporary');
  return parts.join(', ');
}

/**
 * The page's fields; `chain` (the redirect chain the page belongs to, if any) adds its URLs, a long chain
 * collapsed to its first and final URL.
 */
const SOCIAL_LABELS: readonly (readonly [keyof SocialTags, string])[] = [
  ['ogTitle', 'og:title'], ['ogDescription', 'og:description'], ['ogImage', 'og:image'], ['ogUrl', 'og:url'], ['ogType', 'og:type'],
  ['twitterCard', 'twitter:card'], ['twitterTitle', 'twitter:title'], ['twitterDescription', 'twitter:description'], ['twitterImage', 'twitter:image'],
];

/** The page's social tags that are set, under a Social heading; nothing for rows never checked (non-HTML, older sessions). */
function socialLines(social: SocialTags | null): DetailField[] {
  if (!social) return [];
  const set = SOCIAL_LABELS.filter(([key]) => social[key] !== '').map(([key, name]) => ({ label: `  ${name}`, value: social[key] }));
  return [{ label: 'Social', value: set.length === 0 ? '(none)' : '' }, ...set];
}

/** The words no dictionary has, or why there are none; nothing for rows never checked. */
function spellingLines(result: SpellingResult | null): DetailField[] {
  if (!result) return [];
  const { language, words, total, skipped } = result;
  if (skipped === 'no-dictionary') return [{ label: 'Spelling', value: `Not checked: no dictionary for ${language}` }];
  if (skipped) return [{ label: 'Spelling', value: `Not checked: the text doesn’t seem to be in the page’s language (${language})` }];
  if (total === 0) return [{ label: 'Spelling', value: `No mistakes found (${language})` }];
  return [
    { label: 'Spelling', value: `${countOf(total, 'possible mistake')} (${language})`, color: 'yellow' },
    ...words.map(({ word, count, suggestion }) => ({ label: '', value: `${word}${suggestion ? ` → ${suggestion}` : ''}${count > 1 ? ` (${count}×)` : ''}` })),
    ...(total > words.length ? [{ label: '', value: `… ${total - words.length} more` }] : []),
  ];
}

/** The accessibility rules the page breaks, each with its first elements; nothing for rows never checked. */
function accessibilityLines(result: AccessibilityResult | null): DetailField[] {
  if (!result) return [];
  const { violations } = result;
  const checked = result.engine === 'axe' ? 'axe-core' : 'HTML checks only';
  return [
    violations.length === 0
      ? { label: 'Accessibility', value: `No problems (${checked})` }
      : { label: 'Accessibility', value: `${countOf(violations.length, 'problem')} (${checked})`, color: 'yellow' },
    ...violations.flatMap(({ rule, count, samples }) => [
      { label: '', value: `${ISSUE_BY_ID.get(accessibilityIssueId(rule))?.title ?? rule}: ${countOf(count, 'element')}` },
      ...samples.map((sample) => ({ label: '', value: `  ${sample}` })),
    ]),
  ];
}

export function buildFields(page: PageData, chain?: RedirectChain, sitemaps?: readonly string[]): DetailField[] {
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
    ...(chain
      ? [
          { label: 'Redirect Chain', value: chainSummary(chain), color: chain.isLoop ? 'red' : 'yellow' },
          ...chainHopLines(chain.hopUrls).map((value) => ({ label: '', value })),
        ]
      : []),
    { label: 'Canonical', value: page.canonical || '(none)' },
    { label: 'Indexable', value: page.isIndexable ? 'Yes' : 'No', color: page.isIndexable ? 'green' : 'red' },
    ...page.indexabilityReasons.map((reason, i) => ({
      label: i === 0 ? 'Reasons' : '',
      value: reason,
      color: 'yellow' as const,
    })),
    { label: 'Crawl Depth', value: formatDepthCell(page) },
    ...(sitemaps === undefined
      ? []
      : sitemaps.length === 0
        ? [{ label: 'In Sitemap', value: 'No' }]
        : sitemaps.map((value, i) => ({ label: i === 0 ? 'In Sitemap' : '', value }))),
    {
      label: 'Inlinks',
      value: page.inlinksCount === null ? '(not analyzed)' : `${page.inlinksCount} (${page.uniqueInlinksCount ?? 0} unique)`,
    },
    { label: 'Word Count', value: String(page.wordCount) },
    { label: 'Response Time', value: `${page.responseTimeMs}ms` },
    { label: 'Time to First Byte', value: page.ttfbMs === null ? '—' : `${page.ttfbMs}ms` },
    { label: 'HTML Size', value: formatSize(page.htmlBytes) || '—' },
    { label: 'Content Type', value: page.contentType || '(none)' },
    { label: 'Screenshot', value: page.screenshotPath ?? '—' },
    ...(page.uncrawlableLinks && page.uncrawlableLinks.count > 0
      ? [
        { label: 'Uncrawlable Links', value: String(page.uncrawlableLinks.count), color: 'yellow' as const },
        ...page.uncrawlableLinks.samples.map((value) => ({ label: '', value })),
      ]
      : []),
    ...(page.structured
      ? [
        { label: 'Structured Data', value: page.structured.types.join(', ') || '(none)' },
        ...page.structured.errors.map((value) => ({ label: '', value, color: 'red' as const })),
      ]
      : []),
    ...spellingLines(page.spelling),
    ...accessibilityLines(page.accessibility),
    ...socialLines(page.social),
    ...(page.custom
      ? [
        { label: 'Custom', value: '' },
        ...Object.entries(page.custom).map(([name, value]) => ({ label: `  ${name}`, value: value === '' ? '(none)' : String(value) })),
      ]
      : []),
  ];
  // Values come from crawled pages, which can carry ESC/OSC sequences.
  return fields.map((f) => ({ ...f, value: sanitizeForTerminal(f.value) }));
}

const LABEL_WIDTH = 20;

const SECTION_TITLES: Record<DetailSection, string> = { fields: 'Fields', issues: 'Issues', inlinks: 'Inlinks', outlinks: 'Outlinks' };
const URL_WIDTH = 60;
const TYPE_WIDTH = 12;
const ANCHOR_WIDTH = 24;
const REL_WIDTH = 12;
const STATUS_WIDTH = 6;

export const PageDetail: React.FC<PageDetailProps> = ({ page, onClose, isActive, store, sessionId, onOpen, height }) => {
  const [section, setSection] = useState<DetailSection>('fields');
  /** Absolute index of the selected link row; the page shown follows from it and the page size. */
  const [cursor, setCursor] = useState(0);
  const [fieldScroll, setFieldScroll] = useState(0);
  const [issueScroll, setIssueScroll] = useState(0);
  const [status, setStatus] = useState('');
  const statusTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  /** Bumped on unmount and on a page switch: a viewer result for an older value is dropped. */
  const viewGeneration = useRef(0);
  useEffect(() => {
    // A status (and its timer) belongs to the page it was shown for.
    setStatus('');
    return () => {
      viewGeneration.current++;
      clearTimeout(statusTimer.current);
    };
  }, [page.url]);

  const pageSize = linkPageSize(height);
  const fieldHeight = fieldViewHeight(height);
  const listSection = section === 'inlinks' || section === 'outlinks' ? section : null;
  const chain = useMemo(() => getChainFor(store, sessionId, page.url), [store, sessionId, page.url]);
  // The sitemaps listing the page; no line at all when the session has none recorded.
  const sitemaps = useMemo(
    () => (store.sitemaps.count(sessionId) > 0 ? store.sitemaps.sitemapsOf(sessionId, page.url) : undefined),
    [store, sessionId, page.url],
  );
  const fields = useMemo(() => buildFields(page, chain, sitemaps), [page, chain, sitemaps]);
  const issues = useMemo(
    () => (section === 'issues' ? issueLines(store.issues.forPage(sessionId, page.url)) : []),
    [store, sessionId, page.url, section],
  );
  // One page of rows and the total: the lists never load every edge of a page.
  const total = useMemo(() => {
    if (!listSection) return 0;
    return listSection === 'inlinks'
      ? store.links.countInlinks(sessionId, page.url)
      : store.links.countOutlinks(sessionId, page.url);
  }, [store, sessionId, page.url, listSection]);
  const { offset, selected } = listPosition(cursor, total, pageSize);
  const rows = useMemo(() => {
    if (!listSection) return [];
    return listSection === 'inlinks'
      ? store.links.inlinks(sessionId, page.url, offset, pageSize)
      : store.links.outlinks(sessionId, page.url, offset, pageSize);
  }, [store, sessionId, page.url, listSection, offset, pageSize]);

  const switchSection = (dir: 1 | -1) => {
    setSection(nextDetailSection(section, dir));
    setCursor(0);
    setStatus('');
  };

  /** Move the selection to absolute row `index` (clamped); the page follows. */
  const select = (index: number) => {
    if (total === 0) return;
    setCursor(Math.max(0, Math.min(index, total - 1)));
    setStatus('');
  };

  // The fields or the issues: both scroll the same way, each keeping its own position. Clamped on every
  // render, so a resize never leaves the scroll position past the end.
  const lines = section === 'issues' ? issues : fields;
  const setScroll = section === 'issues' ? setIssueScroll : setFieldScroll;
  const shown = fieldWindow(section === 'issues' ? issueScroll : fieldScroll, lines.length, fieldHeight);
  const scrollFields = (delta: number) => {
    setScroll(fieldWindow(shown.start + delta, lines.length, fieldHeight).start);
  };

  useInput((_input, key) => {
    if (!isActive) return;
    if (key.tab) {
      switchSection(key.shift ? -1 : 1);
      return;
    }
    if (_input === 'v' && !listSection) {
      if (!page.screenshotPath) return;
      const flash = (message: string) => {
        setStatus(sanitizeForTerminal(message));
        clearTimeout(statusTimer.current);
        statusTimer.current = setTimeout(() => setStatus(''), 3000);
      };
      const file = screenshotToOpen(store.path, sessionId, page);
      if (!file) {
        flash('Screenshot file not found');
        return;
      }
      const generation = viewGeneration.current;
      void openScreenshot(file, openInViewer, () => generation === viewGeneration.current, flash);
      return;
    }
    if (key.escape || (key.return && !listSection)) {
      onClose();
      return;
    }
    if (!listSection) {
      if (key.upArrow) scrollFields(-1);
      else if (key.downArrow) scrollFields(1);
      else if (key.pageUp) scrollFields(-fieldHeight);
      else if (key.pageDown) scrollFields(fieldHeight);
      return;
    }
    const current = offset + selected;
    if (key.upArrow) select(current - 1);
    else if (key.downArrow) select(current + 1);
    else if (key.pageUp) select(current - pageSize);
    else if (key.pageDown) select(current + pageSize);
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
      height={height}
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
        {SECTIONS.map((s) => (
          <Box key={s} marginRight={2}>
            <Text bold={s === section} color={s === section ? 'cyan' : 'gray'} inverse={s === section}>
              {` ${SECTION_TITLES[s]} `}
            </Text>
          </Box>
        ))}
      </Box>

      {listSection ? (
        <LinkList section={listSection} rows={rows} selected={selected} offset={offset} total={total} />
      ) : section === 'issues' && issues.length === 0 ? (
        <Text color="gray">No issues</Text>
      ) : (
        <FieldList fields={lines} start={shown.start} end={shown.end} noun={section === 'issues' ? 'issues' : 'fields'} />
      )}

      {/* Always one line, so the layout keeps its height. */}
      <Box marginTop={1}>
        <Text color="yellow">{status || ' '}</Text>
      </Box>

      <Box marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
        <Text color="gray">
          {listSection
            ? 'Tab/Shift+Tab: Section  ↑/↓ PgUp/PgDn: Move  Enter: Open  Escape: Close'
            : `Tab/Shift+Tab: Section  ↑/↓ PgUp/PgDn: Scroll  ${page.screenshotPath ? 'v: Screenshot  ' : ''}Escape/Enter: Close`}
        </Text>
      </Box>
    </Box>
  );
};

const FieldList: React.FC<{ fields: DetailField[]; start: number; end: number; noun: string }> = ({ fields, start, end, noun }) => {
  const footer = fieldScrollFooter(start, end, fields.length, noun);
  return (
    <Box flexDirection="column">
      {fields.slice(start, end).map((field, i) => (
        <Box key={`${start + i}-${field.label}`} flexDirection="row">
          <Box width={LABEL_WIDTH}>
            <Text bold>{field.label ? `${field.label}:` : ''}</Text>
          </Box>
          <Box flexShrink={1}>
            <Text color={field.color} wrap="truncate">{field.value}</Text>
          </Box>
        </Box>
      ))}
      <Text color="gray">{footer || ' '}</Text>
    </Box>
  );
};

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
      <Box width={TYPE_WIDTH + 1}><Text bold>Type</Text></Box>
      <Box width={ANCHOR_WIDTH + 1}><Text bold>Anchor</Text></Box>
      <Box width={REL_WIDTH + 1}><Text bold>Rel</Text></Box>
      {section === 'outlinks' ? <Box width={4}><Text bold>Int</Text></Box> : null}
      {section === 'inlinks' ? <Box width={STATUS_WIDTH}><Text bold>Status</Text></Box> : null}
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
            <Box width={TYPE_WIDTH + 1}><Text wrap="truncate">{truncateCell(cells.type, TYPE_WIDTH)}</Text></Box>
            <Box width={ANCHOR_WIDTH + 1}><Text wrap="truncate">{truncateCell(cells.anchor, ANCHOR_WIDTH)}</Text></Box>
            <Box width={REL_WIDTH + 1}><Text wrap="truncate">{truncateCell(cells.rel, REL_WIDTH)}</Text></Box>
            {cells.scope ? <Box width={4}><Text color={cells.scope === 'int' ? 'green' : 'yellow'}>{cells.scope}</Text></Box> : null}
            {cells.status !== undefined ? (
              <Box width={STATUS_WIDTH}>
                <Text color={row.fromStatus !== null && row.fromStatus >= 400 ? 'red' : undefined}>{cells.status}</Text>
              </Box>
            ) : null}
          </Box>
        );
      })}
      <Text color="gray">{linkFooter(offset, rows.length, total)}</Text>
    </Box>
  );
};
