import { statSync } from 'node:fs';
import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import { validateUrl, normalizeUrl, sanitizeForTerminal } from '../utils.js';
import { gradientColor, splashLines, WORDMARK } from './splash.js';

/** Splash animation step: the toad blinks for one step in BLINK_EVERY, and mumbles anew every MUMBLE_EVERY. */
const SPLASH_STEP_MS = 200;
const BLINK_EVERY = 20;
const MUMBLE_EVERY = 15;

/** The toad and its mumbles, then the wordmark shaded green to cyan. */
const Splash: React.FC<{ animate: boolean }> = ({ animate }) => {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!animate) return;
    const timer = setInterval(() => setStep((s) => s + 1), SPLASH_STEP_MS);
    return () => clearInterval(timer);
  }, [animate]);

  const blink = step % BLINK_EVERY === BLINK_EVERY - 1;
  const lines = splashLines(Math.floor(step / MUMBLE_EVERY), blink);
  return (
    <Box flexDirection="column" alignItems="center" marginBottom={1}>
      {lines.map(([toad, words], i) => (
        <Text key={i}>
          <Text color="green">{toad}</Text>
          <Text color="gray">{words}</Text>
        </Text>
      ))}
      <Box flexDirection="column" marginTop={1}>
        {WORDMARK.map((row, r) => (
          <Text key={r}>
            {[...row].map((ch, i) => (
              <Text key={i} color={gradientColor(i, row.length)} bold>{ch}</Text>
            ))}
          </Text>
        ))}
      </Box>
      <Text color="gray" dimColor>a quiet little SEO crawler</Text>
    </Box>
  );
};

interface PromptProps {
  onSubmit: (url: string) => void;
  /** The path of an existing file was entered: start a list crawl of it. Resolves with an error to show, or null. */
  onSubmitFile?: (path: string) => Promise<string | null>;
  onOpenOptions: () => void;
  onOpenSessions?: () => void;
  onQuit: () => void;
  initialValue?: string;
  isActive?: boolean;
  onValueChange?: (value: string) => void;
  /** Shown under the input until the next key, e.g. why the last crawl didn't start. */
  message?: string;
}


/** True when `path` names an existing regular file. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export const Prompt: React.FC<PromptProps> = ({ onSubmit, onSubmitFile, onOpenOptions, onOpenSessions, onQuit, initialValue = '', isActive = true, onValueChange, message }) => {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(message ?? null);
  const terminal = useTerminalSize();
  
  const termHeight = terminal.rows || 24;
  const termWidth = terminal.columns || 80;
  // The splash needs about 15 rows above the prompt box and 56 columns.
  const showSplash = termHeight >= 28 && termWidth >= 60;

  useInput((input, key) => {
    // Ctrl+O for Options and Esc for Quit MUST be before the ctrl/meta guard
    if (key.escape) {
      onQuit();
      return;
    }
    
    if (key.ctrl && input === 'o') {
      onOpenOptions();
      return;
    }

    if (key.ctrl && input === 's') {
      onOpenSessions?.();
      return;
    }

    if (key.return) {
      if (!value.trim()) {
        setError('Please enter a URL');
        return;
      }
      
      const path = value.trim();
      if (onSubmitFile && isFile(path)) {
        void onSubmitFile(path).then((message) => setError(message));
        return;
      }

      const validation = validateUrl(value);
      if (!validation.valid) {
        setError(validation.error || 'Invalid URL');
        return;
      }
      
      const normalized = normalizeUrl(value);
      onSubmit(normalized);
      return;
    }

    if (key.backspace || key.delete) {
      const newValue = value.slice(0, -1);
      setValue(newValue);
      onValueChange?.(newValue);
      setError(null);
      return;
    }

    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.ctrl || key.meta) {
      return;
    }

    const newValue = value + input;
    setValue(newValue);
    onValueChange?.(newValue);
    setError(null);
  }, { isActive });

  return (
    <Box width="100%" height="100%" flexDirection="column" alignItems="center" justifyContent="center">
      {showSplash && (
        <Splash animate={isActive} />
      )}

      <Box flexDirection="column" padding={1} borderStyle="round" borderColor="cyan">
        <Text bold color="cyan">SEO Crawler Target</Text>
        <Box marginTop={1}>
          <Text color="green">❯ </Text>
          <Text>{value}</Text>
          <Text color="gray" dimColor>_</Text>
        </Box>
        {error && (
          <Box marginTop={1}>
            <Text color="red">! {sanitizeForTerminal(error)}</Text>
          </Box>
        )}
        <Box marginTop={1}>
          <Text color="gray" dimColor>Type domain and press Enter (e.g., example.com), or the path of a URL list file</Text>
        </Box>
        <Box marginTop={1}>
          <Text color="gray" dimColor>Ctrl+O Settings | Ctrl+S Sessions | Esc Quit</Text>
        </Box>
      </Box>
    </Box>
  );
};
