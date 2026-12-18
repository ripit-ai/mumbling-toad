import React from 'react';
import os from 'node:os';
import { Box, Text } from 'ink';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import { sanitizeForTerminal } from '../utils.js';
import type { AnalysisProgress } from '../analysis/index.js';

interface StatusBarProps {
  exportMessage?: string;
  errorMessage?: string;
  messageCount?: number;
  consoleOpen?: boolean;
  hasErrorMessages?: boolean;
  isPaused?: boolean;
  /** Path of the crawl database, shown shortened with the session id. */
  dbPath?: string;
  sessionId?: number;
  /** False when no crawl is running (finished, stopped or opened read-only): offers `a Analyze`. */
  crawling?: boolean;
  /** Progress of a running analysis, shown instead of the hints. */
  analysis?: AnalysisProgress | null;
}

/** Shorten a path for display: `~` for the home directory, and `…/` for leading directories beyond `max` characters. */
export function shortenPath(path: string, max = 40, home: string = os.homedir()): string {
  let p = home && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`))
    ? `~${path.slice(home.length)}`
    : path;
  if (p.length > max) {
    const parts = p.split(/[\\/]/);
    // Drop leading directories until it fits, keeping at least the file name.
    while (parts.length > 1 && `…/${parts.join('/')}`.length > max) parts.shift();
    p = `…/${parts.join('/')}`;
  }
  return p;
}

/**
 * The longest session label (db path and `#<sessionId>`) that fits in `room` columns, or '' if none:
 * `~/…/crawls.db #3`, then `crawls.db #3`, then `#3`.
 */
export function sessionLabel(dbPath: string | undefined, sessionId: number | undefined, room = Infinity): string {
  if (!dbPath) return '';
  const id = sessionId === undefined ? '' : ` #${sessionId}`;
  const file = dbPath.split(/[\\/]/).pop() ?? dbPath;
  const candidates = [`${shortenPath(dbPath)}${id}`, `${file}${id}`, id.trim()];
  return candidates.find((c) => c.length > 0 && c.length <= room) ?? '';
}

/**
 * Key hints shown in the status bar; also used for mouse hit-testing in app.tsx. Without a running crawl
 * there is nothing to pause, so `a Analyze` takes the pause hint's place.
 */
export function getHintsText(isPaused: boolean, crawling = true): string {
  const pauseHint = !crawling ? 'a Analyze' : isPaused ? 'p Resume' : 'p Pause';
  // Keep this short: with the console badge it must fit in a 100-column terminal.
  // `s`, `o`, `←→` and Tab still work (see the README); they gave way to the view keys.
  return `/ Search  F Filter  S Sort  1/2/3 View  ${pauseHint}  c Console  e Export  E Exports  q Back`;
}

/**
 * Why `p` may not toggle pause now, or null. A paused crawl is not resumed while an `a` analysis runs:
 * the crawl could finish and start the engine's own analysis on top of it.
 */
export function pauseToggleRefusal(isPaused: boolean, analyzing: boolean): string | null {
  return isPaused && analyzing ? 'Analysis running: resume when it finishes' : null;
}

/** `Analyzing: <label> (<index>/<total>) <pct>%`. */
export function analysisText(p: AnalysisProgress): string {
  return `Analyzing: ${p.label} (${p.index}/${p.total}) ${p.pct}%`;
}

/**
 * The status bar message: error, else export result, else analysis progress, else the paused notice or
 * key hints. Sanitized.
 */
export function statusMessage({
  errorMessage = '',
  exportMessage = '',
  isPaused = false,
  crawling = true,
  analysis = null,
}: {
  errorMessage?: string;
  exportMessage?: string;
  isPaused?: boolean;
  crawling?: boolean;
  analysis?: AnalysisProgress | null;
}): string {
  // Error messages quote crawled URLs and error text.
  return sanitizeForTerminal(
    errorMessage ||
      exportMessage ||
      (analysis ? analysisText(analysis) : '') ||
      (isPaused ? 'PAUSED — press p to resume, a to analyze' : getHintsText(isPaused, crawling)),
  );
}

const BADGE_PADDING = 1;
const ACTIVE_BADGE_PADDING = 0;
const LABEL_GAP = 2;

export const StatusBar: React.FC<StatusBarProps> = ({
  exportMessage = '',
  errorMessage = '',
  messageCount = 0,
  consoleOpen = false,
  hasErrorMessages = false,
  isPaused = false,
  dbPath,
  sessionId,
  crawling = true,
  analysis = null,
}) => {
  const terminal = useTerminalSize();
  const displayMessage = statusMessage({ errorMessage, exportMessage, isPaused, crawling, analysis });
  const color = errorMessage ? 'red' : analysis ? 'cyan' : isPaused ? 'yellow' : undefined;
  const showBadge = messageCount > 0;
  const badgeColor = hasErrorMessages ? 'yellow' : 'cyan';
  // The session label only shows when it fits beside the message; the hints never give way to it.
  const badgeWidth = showBadge ? `[C: ${messageCount}]`.length + (consoleOpen ? ACTIVE_BADGE_PADDING : BADGE_PADDING) : 0;
  const room = (terminal.columns ?? 0) - 2 - badgeWidth - displayMessage.length - LABEL_GAP;
  const label = sessionLabel(dbPath, sessionId, room);

  return (
    <Box 
      width="100%" 
      borderStyle="single" 
      borderLeft={false} 
      borderRight={false} 
      borderBottom={false} 
      borderColor="gray" 
      paddingX={1}
      justifyContent="space-between"
    >
      <Text dimColor color={color}>
        {showBadge && (
          <Text
            color={badgeColor}
            inverse={consoleOpen}
            bold={consoleOpen}
          >
            {[
              '[',
              `C: ${messageCount}`,
              ']'
            ].join('')}
          </Text>
        )}
        {showBadge && <Text>{' '.repeat(consoleOpen ? ACTIVE_BADGE_PADDING : BADGE_PADDING)}</Text>}
        {displayMessage}
      </Text>
      {label && (
        <Box flexShrink={0} marginLeft={LABEL_GAP}>
          <Text dimColor>{label}</Text>
        </Box>
      )}
    </Box>
  );
};
