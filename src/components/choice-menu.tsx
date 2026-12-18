import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { sanitizeForTerminal } from '../utils.js';

export interface ChoiceOption<T> {
  id: T;
  label: string;
}

interface ChoiceMenuProps<T> {
  title: string;
  options: readonly ChoiceOption<T>[];
  /** Enter on an option. */
  onChoose: (id: T) => void;
  /** Esc. */
  onCancel: () => void;
}

/** A small ↑↓ Enter Esc menu. While it is mounted it owns the keyboard (the app and table ignore input). */
export function ChoiceMenu<T>({ title, options, onChoose, onCancel }: ChoiceMenuProps<T>): React.ReactElement {
  const [index, setIndex] = useState(0);

  useInput((_input, key) => {
    if (key.escape) onCancel();
    else if (key.upArrow) setIndex((i) => Math.max(0, i - 1));
    else if (key.downArrow) setIndex((i) => Math.min(options.length - 1, i + 1));
    else if (key.return && options[index]) onChoose(options[index].id);
  }, { isActive: true });

  // Every cell inside the border is written (padded with spaces): the menu floats over the table, and Ink
  // doesn't clear what an absolute box covers.
  const labels = options.map((o) => sanitizeForTerminal(o.label));
  const hint = '↑↓ Enter Esc';
  const inner = Math.max(title.length, hint.length, ...labels.map((l) => l.length + 2)) + 2;
  const pad = (text: string) => ` ${text}`.padEnd(inner);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" width={inner + 2}>
      <Text bold>{pad(sanitizeForTerminal(title))}</Text>
      {labels.map((label, i) => (
        <Text key={i} inverse={i === index} wrap="truncate">
          {pad(`${i === index ? '❯ ' : '  '}${label}`)}
        </Text>
      ))}
      <Text dimColor>{pad(hint)}</Text>
    </Box>
  );
}
