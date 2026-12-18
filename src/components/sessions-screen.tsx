import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import type { Store } from '../storage/store.js';
import { SessionLockedError, type SessionRecord } from '../storage/sessions.js';
import { formatSessionList } from '../sessions/format.js';
import { hasPendingWork, sessionCounts } from '../sessions/lifecycle.js';
import { sanitizeForTerminal } from '../utils.js';

interface SessionsScreenProps {
  store: Store;
  /** Esc: back to where the screen was opened from. */
  onClose: () => void;
  /** `v`: open the session read-only. */
  onView: (id: number) => void;
  /** `r` / `R`: continue or crawl again; the app shows the runtime Options step first. */
  onResume: (id: number) => void;
  onRestart: (id: number) => void;
  /** A message to show on arrival, e.g. why a launch fell back to this screen. */
  initialMessage?: string;
  isActive?: boolean;
}

type Confirm = { kind: 'restart' | 'delete'; id: number } | null;

function load(store: Store): { sessions: SessionRecord[]; lines: string[]; header: string } {
  const sessions = store.sessions.list();
  const { pages, queued } = sessionCounts(store);
  const [header = '', ...lines] = sessions.length > 0 ? formatSessionList(sessions, pages, queued).split('\n') : [];
  return { sessions, lines, header };
}

/**
 * Rows the screen uses besides the session list: border 2, padding 2, title and its margin 2, column header 1,
 * message line and its margin 2, hints box (bordered) and its margin 4.
 */
const SCREEN_CHROME_ROWS = 13;

export const SessionsScreen: React.FC<SessionsScreenProps> = ({
  store,
  onClose,
  onView,
  onResume,
  onRestart,
  initialMessage = '',
  isActive = true,
}) => {
  const terminal = useTerminalSize();
  const [data, setData] = useState(() => load(store));
  const [selected, setSelected] = useState(0);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [message, setMessage] = useState(initialMessage);

  const { sessions } = data;
  const current = sessions[Math.min(selected, sessions.length - 1)];
  const lockOwner = (s: SessionRecord): number | null => store.sessions.lockedBy(s);

  const refresh = () => {
    const next = load(store);
    setData(next);
    setSelected((i) => Math.max(0, Math.min(i, next.sessions.length - 1)));
  };

  useInput((input, key) => {
    if (confirm) {
      const { kind, id } = confirm;
      setConfirm(null);
      if (input !== 'y' && input !== 'Y') {
        setMessage('Cancelled.');
        return;
      }
      if (kind === 'restart') {
        onRestart(id);
        return;
      }
      try {
        // Same as `--delete-session`: refuses a session another live process is crawling.
        store.sessions.acquireLock(id);
        const warning = store.deleteSession(id);
        setMessage(warning ? `Deleted session ${id}. ${warning}` : `Deleted session ${id}.`);
      } catch (err) {
        setMessage(err instanceof SessionLockedError ? err.message : `Could not delete: ${err instanceof Error ? err.message : String(err)}`);
      }
      refresh();
      return;
    }

    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setSelected((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelected((i) => Math.min(sessions.length - 1, i + 1));
      return;
    }
    if (!current) return;
    setMessage('');

    const owner = lockOwner(current);
    if (input === 'v') {
      onView(current.id);
    } else if (input === 'r' || input === 'R' || input === 'd') {
      if (owner !== null) {
        setMessage(`Session ${current.id} is in use by process ${owner}.`);
      } else if (input === 'r') {
        if (!hasPendingWork(store, current.id)) {
          setMessage(`Session ${current.id} has no pending URLs to resume; press v to view it or R to restart.`);
        } else {
          onResume(current.id);
        }
      } else if (input === 'R') {
        setConfirm({ kind: 'restart', id: current.id });
      } else {
        setConfirm({ kind: 'delete', id: current.id });
      }
    }
  }, { isActive });

  // Keep the selected row visible: reserve rows for the frame, title, header, message and hints.
  const visible = Math.max(3, (terminal.rows || 24) - SCREEN_CHROME_ROWS);
  const start = Math.min(Math.max(0, selected - visible + 1), Math.max(0, sessions.length - visible));
  const shown = sessions.slice(start, start + visible);

  return (
    <Box width="100%" height="100%" borderStyle="single" borderColor="green" flexDirection="column" paddingX={2} paddingY={1}>
      <Box marginBottom={1} justifyContent="center">
        <Text bold color="green">Sessions</Text>
        <Text color="gray"> ({sanitizeForTerminal(store.path)})</Text>
      </Box>

      {sessions.length === 0 ? (
        <Text color="gray">No sessions in this database yet.</Text>
      ) : (
        <Box flexDirection="column">
          <Text bold>{`  ${data.header}`}</Text>
          {shown.map((s, i) => {
            const index = start + i;
            const isSelected = index === Math.min(selected, sessions.length - 1);
            const owner = lockOwner(s);
            return (
              <Text key={s.id} color={isSelected ? 'cyan' : undefined} bold={isSelected} wrap="truncate-end">
                {`${isSelected ? '>' : ' '} ${data.lines[index] ?? ''}${owner !== null ? `  (in use by ${owner})` : ''}`}
              </Text>
            );
          })}
        </Box>
      )}

      <Box marginTop={1} height={1}>
        {confirm ? (
          <Text color="yellow">
            {confirm.kind === 'restart'
              ? `Restart session ${confirm.id}? This deletes its crawled data. [y/N]`
              : `Delete session ${confirm.id} and all its data? [y/N]`}
          </Text>
        ) : (
          <Text color="yellow">{message}</Text>
        )}
      </Box>

      <Box marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
        <Text color="gray">↑↓ Select • r Resume • R Restart • v View • d Delete • Esc Back</Text>
      </Box>
    </Box>
  );
};
