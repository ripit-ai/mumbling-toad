import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { MAX_PATTERNS, validatePattern } from '../crawler/scope.js';
import { sanitizeForTerminal } from '../utils.js';

/**
 * Save one pattern into the list: replaces item `index`, or appends when `index` equals the list length.
 * An empty or invalid pattern leaves the list unchanged and returns the error.
 */
export function applyPatternEdit(
  list: readonly string[],
  index: number,
  value: string,
): { list: string[]; error: string | null } {
  if (value === '') return { list: [...list], error: 'Pattern is empty' };
  if (index >= list.length && list.length >= MAX_PATTERNS) {
    return { list: [...list], error: `At most ${MAX_PATTERNS} patterns are allowed` };
  }
  const error = validatePattern(value);
  if (error) return { list: [...list], error };
  const next = [...list];
  next[index] = value;
  return { list: next, error: null };
}

/**
 * The text a keypress adds to the edit buffer: the whole input (a paste arrives as one multi-character
 * input) minus control characters; nothing for ctrl/meta chords.
 */
export function typedText(input: string, key: { ctrl?: boolean; meta?: boolean }): string {
  if (key.ctrl || key.meta) return '';
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

interface PatternListEditorProps {
  title: string;
  patterns: string[];
  isActive: boolean;
  /** Called with the final list when the editor closes (Esc). */
  onClose: (patterns: string[]) => void;
}

export const PatternListEditor: React.FC<PatternListEditorProps> = ({ title, patterns, isActive, onClose }) => {
  const [list, setList] = useState<string[]>([...patterns]);
  const [selected, setSelected] = useState(0);
  /** Index being edited (list.length = a new item), or null when browsing. */
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [buffer, setBuffer] = useState('');
  const [error, setError] = useState<string | null>(null);

  useInput((input, key) => {
    if (!isActive) return;

    if (editIndex !== null) {
      if (key.escape) {
        setEditIndex(null);
        setBuffer('');
        setError(null);
      } else if (key.return) {
        const res = applyPatternEdit(list, editIndex, buffer);
        if (res.error) {
          setError(res.error);
          return;
        }
        setList(res.list);
        setSelected(editIndex);
        setEditIndex(null);
        setBuffer('');
        setError(null);
      } else if (key.backspace || key.delete) {
        setBuffer((b) => b.slice(0, -1));
      } else {
        const text = typedText(input, key);
        if (text) setBuffer((b) => b + text);
      }
      return;
    }

    if (key.escape) onClose(list);
    else if (key.upArrow) setSelected((s) => Math.max(0, s - 1));
    else if (key.downArrow) setSelected((s) => Math.min(Math.max(0, list.length - 1), s + 1));
    else if (input === 'a') {
      setEditIndex(list.length);
      setBuffer('');
    } else if (key.return && list.length > 0) {
      setEditIndex(selected);
      setBuffer(list[selected] ?? '');
    } else if (input === 'd' && list.length > 0) {
      setList((l) => l.filter((_, i) => i !== selected));
      setSelected((s) => Math.max(0, Math.min(s, list.length - 2)));
    }
  }, { isActive });

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="green" paddingX={2} paddingY={1} width="100%">
      <Text bold color="green">{title}</Text>
      <Box flexDirection="column" marginY={1}>
        {list.length === 0 && editIndex === null && <Text color="gray">No patterns.</Text>}
        {list.map((p, i) => (
          <Box key={i} flexDirection="column">
            {editIndex === i ? (
              <Text backgroundColor="blue" color="white">{sanitizeForTerminal(buffer)}_</Text>
            ) : (
              <Text color={i === selected ? 'cyan' : undefined}>
                {i === selected ? '> ' : '  '}{sanitizeForTerminal(p)}
              </Text>
            )}
            {editIndex === i && error && <Text color="red">{sanitizeForTerminal(error)}</Text>}
          </Box>
        ))}
        {editIndex === list.length && (
          <Box flexDirection="column">
            <Text backgroundColor="blue" color="white">{sanitizeForTerminal(buffer)}_</Text>
            {error && <Text color="red">{sanitizeForTerminal(error)}</Text>}
          </Box>
        )}
      </Box>
      <Text color="gray">Up/Down: Select • a: Add • Enter: Edit • d: Delete • Escape: {editIndex === null ? 'Back' : 'Cancel'}</Text>
    </Box>
  );
};
