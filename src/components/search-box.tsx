import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { sanitizeForTerminal } from '../utils.js';
import { editLine } from './view-state.js';

interface SearchBoxProps {
  initialValue?: string;
  width: number;
  /** Enter: apply the text. */
  onSubmit: (value: string) => void;
  /** Esc: close and clear the search. */
  onCancel: () => void;
}

/** The `/` one-line search input. While it is mounted it owns the keyboard (the app and table ignore input). */
export const SearchBox: React.FC<SearchBoxProps> = ({ initialValue = '', width, onSubmit, onCancel }) => {
  const [value, setValue] = useState(initialValue);

  useInput((input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.return) {
      onSubmit(value);
      return;
    }
    if (key.ctrl || key.meta || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.tab) return;
    setValue((v) => editLine(v, input, key));
  }, { isActive: true });

  // Show the end of a long search: that is where the cursor is.
  const room = Math.max(1, width - 3);
  const shown = Array.from(sanitizeForTerminal(value)).slice(-room).join('');
  return (
    <Box width={width} height={1}>
      <Text color="cyan">/</Text>
      <Text>{shown}</Text>
      <Text color="gray">_</Text>
    </Box>
  );
};
