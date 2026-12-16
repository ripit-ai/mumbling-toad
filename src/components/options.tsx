import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { CrawlOptions } from '../crawler/types.js';
import { cyclePreset } from '../crawler/user-agents.js';
import { PatternListEditor } from './pattern-list-editor.js';
import { crawlScopeLabel, displayOptionValue, editableFields, toggleCrawlScope, userAgentLabel, type OptionsMode } from './options-mode.js';

interface OptionsProps {
  options: CrawlOptions;
  onClose: (updatedOptions: CrawlOptions) => void;
  isActive: boolean;
  /** Which fields can be changed. Defaults to all of them. */
  mode?: OptionsMode;
  /** A line shown under the title, e.g. why the screen is open. */
  note?: string;
}

type FieldType = 'number' | 'boolean' | 'text' | 'list' | 'scope' | 'disabled';

interface FieldConfig {
  key: keyof CrawlOptions;
  label: string;
  type: FieldType;
  suffix?: string;
}

const FIELDS: FieldConfig[] = [
  { key: 'maxConcurrency', label: 'Concurrency Limit', type: 'number' },
  { key: 'requestDelayMs', label: 'Request Delay (ms)', type: 'number' },
  { key: 'maxPages', label: 'Max Pages', type: 'number' },
  { key: 'maxDepth', label: 'Crawl Depth (0 = start page only)', type: 'number' },
  { key: 'respectRobotsTxt', label: 'Respect robots.txt', type: 'boolean' },
  { key: 'renderJs', label: 'JS Rendering', type: 'disabled', suffix: ' (coming soon)' },
  { key: 'userAgent', label: 'User-Agent', type: 'text' },
  { key: 'robotsUserAgent', label: 'robots.txt User-Agent', type: 'text' },
  { key: 'crawlScope', label: 'Crawl scope', type: 'scope' },
  { key: 'include', label: 'Include patterns (regex)', type: 'list' },
  { key: 'exclude', label: 'Exclude patterns (regex)', type: 'list' },
];

const LABEL_WIDTH = 36;

export const Options: React.FC<OptionsProps> = ({ options, onClose, isActive, mode = 'edit', note }) => {
  const editable = editableFields(mode);
  const [currentOptions, setCurrentOptions] = useState<CrawlOptions>({ ...options });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [editBuffer, setEditBuffer] = useState('');
  const [listField, setListField] = useState<'include' | 'exclude' | null>(null);

  useInput((input, key) => {
    if (!isActive || listField) return;

    if (isEditing) {
      if (key.escape || key.return) {
        if (key.return) {
          const field = FIELDS[selectedIndex];
          if (field) {
            let newValue: any = editBuffer;

            if (field.type === 'number') {
              const num = parseInt(editBuffer, 10);
              newValue = isNaN(num) ? 0 : num;
            }
            
            setCurrentOptions(prev => ({
              ...prev,
              [field.key]: newValue
            }));
          }
        }
        
        setIsEditing(false);
        setEditBuffer('');
        return;
      }

      if (key.backspace || key.delete) {
        setEditBuffer(prev => prev.slice(0, -1));
        return;
      }

      if (input.length === 1) {
          setEditBuffer(prev => prev + input);
      }
      return;
    }

    if (key.escape) {
      onClose(currentOptions);
    } else if (key.upArrow) {
      setSelectedIndex(prev => (prev > 0 ? prev - 1 : FIELDS.length - 1));
    } else if (key.downArrow) {
      setSelectedIndex(prev => (prev < FIELDS.length - 1 ? prev + 1 : 0));
    } else if (key.leftArrow || key.rightArrow) {
      const field = FIELDS[selectedIndex];
      if (field?.type === 'scope') {
        if (editable.includes('crawlScope')) setCurrentOptions(prev => ({ ...prev, crawlScope: toggleCrawlScope(prev.crawlScope) }));
        return;
      }
      // ←/→ on the User-Agent field cycles the presets (UA string and robots.txt token together).
      if (field?.key !== 'userAgent' || !editable.includes('userAgent')) return;
      const dir = key.rightArrow ? 1 : -1;
      setCurrentOptions(prev => ({ ...prev, ...cyclePreset(prev, dir) }));
    } else if (key.return) {
      const field = FIELDS[selectedIndex];
      
      if (field) {
        if (field.type === 'disabled' || !editable.includes(field.key)) return;

        if (field.type === 'list') {
          setListField(field.key as 'include' | 'exclude');
        } else if (field.type === 'scope') {
          setCurrentOptions(prev => ({ ...prev, crawlScope: toggleCrawlScope(prev.crawlScope) }));
        } else if (field.type === 'boolean') {
          setCurrentOptions(prev => ({
            ...prev,
            [field.key]: !prev[field.key]
          }));
        } else {
          setIsEditing(true);
          setEditBuffer(String(currentOptions[field.key]));
        }
      }
    }
  }, { isActive: isActive && !listField });

  if (listField) {
    const field = FIELDS.find((f) => f.key === listField)!;
    return (
      <PatternListEditor
        title={field.label}
        patterns={currentOptions[listField]}
        isActive={isActive}
        onClose={(patterns) => {
          setCurrentOptions((prev) => ({ ...prev, [listField]: patterns }));
          setListField(null);
        }}
      />
    );
  }

  return (
    <Box 
      width="100%" 
      height="100%" 
      borderStyle="single" 
      borderColor="green" 
      flexDirection="column"
      paddingX={2}
      paddingY={1}
    >
      <Box marginBottom={1} justifyContent="center">
        <Text bold color="green">Crawl Options</Text>
      </Box>
      {mode === 'read-only' && (
        <Box marginBottom={1} justifyContent="center">
          <Text color="yellow">Changes apply to the next session.</Text>
        </Box>
      )}
      {mode === 'runtime-only' && (
        <Box marginBottom={1} justifyContent="center">
          <Text color="yellow">Only Max Pages, Concurrency and Request Delay can change on a stored session.</Text>
        </Box>
      )}
      {note && (
        <Box marginBottom={1} justifyContent="center">
          <Text color="yellow">{note}</Text>
        </Box>
      )}

      <Box flexDirection="column" gap={1}>
        {FIELDS.map((field, index) => {
          const isSelected = index === selectedIndex;
          const isFieldEditing = isSelected && isEditing;
          const value = currentOptions[field.key];
          const locked = field.type === 'disabled' || !editable.includes(field.key);
          
          let displayValue = displayOptionValue(value);
          if (field.type === 'boolean') {
            displayValue = value ? 'Yes' : 'No';
          }
          if (field.type === 'list') {
            const n = (value as string[]).length;
            displayValue = `${n} pattern${n === 1 ? '' : 's'}`;
          }
          if (field.type === 'disabled') {
              displayValue = 'No' + (field.suffix || '');
          }
          if (field.type === 'scope') {
            displayValue = crawlScopeLabel(currentOptions.crawlScope);
          }

          return (
            <Box key={field.key} flexDirection="row">
              <Box width={2} justifyContent="flex-end" marginRight={1}>
                {isSelected && <Text color="cyan">{'>'}</Text>}
              </Box>
              
              <Box width={LABEL_WIDTH}>
                <Text color={isSelected ? 'cyan' : undefined} bold={isSelected}>
                  {field.key === 'userAgent' ? userAgentLabel(currentOptions) : field.label}:
                </Text>
              </Box>

              <Box>
                {isFieldEditing ? (
                  <Text backgroundColor="blue" color="white">
                    {displayOptionValue(editBuffer)}_
                  </Text>
                ) : (
                  <Text color={locked ? 'gray' : 'white'}>
                    {displayValue}
                  </Text>
                )}
              </Box>
            </Box>
          );
        })}
      </Box>

      <Box marginTop={2} borderStyle="single" borderColor="gray" paddingX={1}>
        <Text color="gray">
          Up/Down: Navigate • Enter: Edit/Toggle • Left/Right: UA preset / scope • Escape: {mode === 'read-only' ? 'Close' : 'Close & Save'}
        </Text>
      </Box>
    </Box>
  );
};
