import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { MAX_PATTERNS, validatePattern } from '../crawler/scope.js';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import { sanitizeForTerminal } from '../utils.js';

/**
 * Save one pattern into the list: replaces item `index`, or appends when `index` equals the list length.
 * An empty or invalid pattern leaves the list unchanged and returns the error.
 */
export function applyPatternEdit(
  list: readonly string[],
  index: number,
  value: string,
  validate?: (value: string, others: readonly string[]) => string | null,
  max?: number,
): { list: string[]; error: string | null } {
  if (value === '') return { list: [...list], error: validate ? 'Entry is empty' : 'Pattern is empty' };
  const cap = max ?? MAX_PATTERNS;
  if (index >= list.length && list.length >= cap) {
    return { list: [...list], error: max === undefined ? `At most ${MAX_PATTERNS} patterns are allowed` : `At most ${max} entries are allowed` };
  }
  const error = validate ? validate(value, list.filter((_, i) => i !== index)) : validatePattern(value);
  if (error) return { list: [...list], error };
  const next = [...list];
  next[index] = value;
  return { list: next, error: null };
}

/**
 * Save what was typed or pasted into a list of words: each word becomes an entry, the first at `index` and the rest at
 * the end, without those already listed. On an error the list stays as it was.
 */
export function applyWordsEdit(
  list: readonly string[], index: number, value: string, validate: (value: string, others: readonly string[]) => string | null, max: number,
): { list: string[]; error: string | null } {
  const others = list.filter((_, i) => i !== index);
  const words = [...new Set(value.split(/\s+/).filter((w) => w !== '' && !others.includes(w)))];
  if (words.length === 0) return { list: [...list], error: value.trim() === '' ? 'Entry is empty' : 'Already in the list' };
  let next = [...list];
  for (const [i, word] of words.entries()) {
    const saved = applyPatternEdit(next, i === 0 ? index : next.length, word, validate, max);
    if (saved.error) return { list: [...list], error: saved.error };
    next = saved.list;
  }
  return { list: next, error: null };
}

/** The entries [from, to) to show so that the selected one is in view, when only `rows` fit. */
export function visibleRange(count: number, selected: number, rows: number): [number, number] {
  const from = Math.max(0, Math.min(selected - Math.floor(rows / 2), count - rows));
  return [from, Math.min(count, from + rows)];
}

/** Terminal rows the editor needs around its list: borders, title, hint, margins, key help and error. */
const CHROME_ROWS = 12;

/**
 * The text a keypress adds to the edit buffer: the whole input (a paste arrives as one multi-character
 * input) minus control characters; nothing for ctrl/meta chords. In a list of words, line breaks and tabs become spaces.
 */
export function typedText(input: string, key: { ctrl?: boolean; meta?: boolean }, words = false): string {
  if (key.ctrl || key.meta) return '';
  if (words) input = input.replace(/[\r\n\t]/g, ' ');
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

interface PatternListEditorProps {
  title: string;
  patterns: string[];
  isActive: boolean;
  /** Called with the final list when the editor closes (Esc). */
  onClose: (patterns: string[]) => void;
  /** Checks an entry against the list's other entries; the regex check by default. */
  validate?: (value: string, others: readonly string[]) => string | null;
  /** A line of syntax help under the title. */
  hint?: string;
  /** What the list holds, for "No patterns." (default "patterns"). */
  noun?: string;
  /** Most entries (default MAX_PATTERNS). */
  max?: number;
  /** The entries are single words: several typed or pasted at once become several entries. */
  words?: boolean;
}

export const PatternListEditor: React.FC<PatternListEditorProps> = ({ title, patterns, isActive, onClose, validate, hint, noun = 'patterns', max, words = false }) => {
  const [list, setList] = useState<string[]>([...patterns]);
  const [selected, setSelected] = useState(0);
  /** Index being edited (list.length = a new item), or null when browsing. */
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [buffer, setBuffer] = useState('');
  const [error, setError] = useState<string | null>(null);

  const rows = Math.max(5, (useTerminalSize().rows || 24) - CHROME_ROWS);
  const [from, to] = visibleRange(list.length, editIndex ?? selected, rows);

  useInput((input, key) => {
    if (!isActive) return;

    if (editIndex !== null) {
      if (key.escape) {
        setEditIndex(null);
        setBuffer('');
        setError(null);
      } else if (key.return) {
        const res = words && validate && max ? applyWordsEdit(list, editIndex, buffer, validate, max) : applyPatternEdit(list, editIndex, buffer, validate, max);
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
        const text = typedText(input, key, words);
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
      {hint && <Text color="gray">{hint}</Text>}
      <Box flexDirection="column" marginY={1}>
        {list.length === 0 && editIndex === null && <Text color="gray">No {noun}.</Text>}
        {from > 0 && <Text color="gray">  … {from} above</Text>}
        {list.slice(from, to).map((p, at) => [p, from + at] as const).map(([p, i]) => (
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
        {to < list.length && <Text color="gray">  … {list.length - to} below</Text>}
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
