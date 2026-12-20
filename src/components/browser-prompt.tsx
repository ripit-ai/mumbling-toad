import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { InstallProgress, installBrowser } from '../browser/install.js';
import { sanitizeForTerminal } from '../utils.js';

interface BrowserPromptProps {
  /** False on a resume or restart: the session was rendered, so it can't go on without. */
  canSkip: boolean;
  install: typeof installBrowser;
  onInstalled: () => void;
  onSkip: () => void;
  onBack: () => void;
}

type Phase = { kind: 'asking'; failure: string | null } | { kind: 'downloading'; progress: InstallProgress | null };

/** Shown when a crawl is about to render JavaScript and the browser for it isn't installed. */
export const BrowserPrompt: React.FC<BrowserPromptProps> = ({ canSkip, install, onInstalled, onSkip, onBack }) => {
  const [phase, setPhase] = useState<Phase>({ kind: 'asking', failure: null });
  /** The download in progress. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const download = () => {
    const stop = new AbortController();
    running.current = stop;
    setPhase({ kind: 'downloading', progress: null });
    install({ signal: stop.signal, onProgress: (progress) => setPhase({ kind: 'downloading', progress }) }).then(
      () => {
        running.current = null;
        onInstalled();
      },
      (err: unknown) => {
        running.current = null;
        const failure = stop.signal.aborted ? null : err instanceof Error ? err.message : String(err);
        setPhase({ kind: 'asking', failure });
      },
    );
  };

  useInput((input, key) => {
    if (running.current) {
      if (key.escape) running.current.abort();
      return;
    }
    if (key.escape) onBack();
    else if (input.toLowerCase() === 'y') download();
    else if (canSkip && input.toLowerCase() === 'n') onSkip();
  });

  if (phase.kind === 'downloading') {
    const { progress } = phase;
    return (
      <Screen>
        <Text>Downloading the browser…{progress ? ` ${progress.percent}% of ${progress.total}` : ''}</Text>
        <Text color="gray">[Esc] Cancel</Text>
      </Screen>
    );
  }
  return (
    <Screen>
      <Text>JavaScript rendering needs a browser (about 120 MB, downloaded once).</Text>
      {phase.failure === null
        ? <Text>Download it now?</Text>
        : <Text color="red">The download failed: {sanitizeForTerminal(phase.failure)}</Text>}
      <Text color="cyan">
        {[`[Y] ${phase.failure === null ? 'Yes' : 'Try again'}`, ...(canSkip ? ['[N] No, crawl without rendering'] : []), '[Esc] Back'].join('   ')}
      </Text>
    </Screen>
  );
};

const Screen: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box width="100%" height="100%" flexDirection="column" alignItems="center" justifyContent="center">{children}</Box>
);
