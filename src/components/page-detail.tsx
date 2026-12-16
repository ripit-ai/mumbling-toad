import React from 'react';
import { Box, Text, useInput } from 'ink';
import type { PageData } from '../crawler/types.js';
import { formatDepthCell, formatStatusCell } from './table-window.js';
import { sanitizeForTerminal } from '../utils.js';

interface PageDetailProps {
  page: PageData;
  onClose: () => void;
  isActive: boolean;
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

export const PageDetail: React.FC<PageDetailProps> = ({ page, onClose, isActive }) => {
  useInput((_input, key) => {
    if (!isActive) return;
    if (key.escape || key.return) {
      onClose();
    }
  }, { isActive });

  const fields = buildFields(page);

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

      <Box flexDirection="column">
        {fields.map((field, i) => (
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

      <Box marginTop={2} borderStyle="single" borderColor="gray" paddingX={1}>
        <Text color="gray">
          Escape/Enter: Close
        </Text>
      </Box>
    </Box>
  );
};
