import { basename } from 'node:path';
import React, { useEffect, useState } from 'react';
import { ignoreEntryError, MAX_IGNORED } from '../spelling/ignore.js';
import { Box, Text, useInput } from 'ink';
import { CrawlOptions } from '../crawler/types.js';
import { cyclePreset } from '../crawler/user-agents.js';
import { parseViewportSize, stepViewport, viewportLabel } from '../crawler/viewports.js';
import { PatternListEditor, typedText } from './pattern-list-editor.js';
import { authLabel } from '../credentials/spec.js';
import { sanitizeForTerminal } from '../utils.js';
import { useTerminalSize } from '../hooks/use-terminal-size.js';
import { MAX_RULES, parseExtractionRule, parseSearchRule } from '../crawler/custom-rules.js';
import {
  BROWSER_MEMORY_NOTE, OPTIONS_SECTIONS, crawlScopeLabel, displayOptionValue, fieldLocked, nextSection, parseRenderWait,
  renderJsLabel, screenshotLabel, stepScreenshots, toggleCrawlScope, userAgentLabel, type FieldKey, type OptionsMode, type OptionsSection,
} from './options-mode.js';

export interface OptionsSaving {
  /** Where the settings came from, e.g. `your defaults (edited)`. */
  label: (current: CrawlOptions) => string;
  /** Both saves throw an Error whose message is shown. */
  saveDefaults: (options: CrawlOptions) => void;
  /** 'exists': nothing written; ask, then call again with replace true. */
  saveFile: (path: string, options: CrawlOptions, replace: boolean) => 'saved' | 'exists';
}

/** What the footer shows in place of the keys. A message stays until the next key. */
type Footer =
  | { kind: 'path'; path: string }
  | { kind: 'replace'; path: string }
  | { kind: 'message'; text: string; error: boolean };

interface OptionsProps {
  options: CrawlOptions;
  onClose: (updatedOptions: CrawlOptions) => void;
  isActive: boolean;
  /** Which fields can be changed. Defaults to all of them. */
  mode?: OptionsMode;
  /** A line shown under the title, e.g. why the screen is open. */
  note?: string;
  /** Shows where the settings came from, and adds the save keys. */
  saving?: OptionsSaving;
}

type FieldType = 'number' | 'boolean' | 'text' | 'list' | 'scope' | 'screenshots' | 'viewport';

interface FieldConfig {
  label: string;
  type: FieldType;
}

const FIELDS: Record<FieldKey, FieldConfig> = {
  maxConcurrency: { label: 'Concurrency Limit', type: 'number' },
  requestDelayMs: { label: 'Request Delay (ms)', type: 'number' },
  maxPages: { label: 'Max Pages', type: 'number' },
  maxDepth: { label: 'Crawl Depth (0 = start only)', type: 'number' },
  crawlScope: { label: 'Crawl scope', type: 'scope' },
  include: { label: 'Include patterns (regex)', type: 'list' },
  exclude: { label: 'Exclude patterns (regex)', type: 'list' },
  userAgent: { label: 'User-Agent', type: 'text' },
  respectRobotsTxt: { label: 'Respect robots.txt', type: 'boolean' },
  respectMetaRobots: { label: 'Respect meta robots', type: 'boolean' },
  readSitemaps: { label: 'Read XML sitemaps', type: 'boolean' },
  autoThrottle: { label: 'Auto throttle', type: 'boolean' },
  crawlSitemapUrls: { label: 'Crawl sitemap URLs', type: 'boolean' },
  robotsUserAgent: { label: 'robots.txt User-Agent', type: 'text' },
  renderJs: { label: 'JavaScript rendering', type: 'boolean' },
  blockAssets: { label: 'Block images, media, fonts', type: 'boolean' },
  renderWaitMs: { label: 'Wait for network idle (ms)', type: 'number' },
  screenshots: { label: 'Screenshots', type: 'screenshots' },
  viewport: { label: 'Window size', type: 'viewport' },
  accessibility: { label: 'Accessibility (axe-core)', type: 'boolean' },
  spelling: { label: 'Check spelling', type: 'boolean' },
  spellingIgnore: { label: 'Ignored words', type: 'list' },
  customSearch: { label: 'Custom search', type: 'list' },
  customExtraction: { label: 'Custom extraction', type: 'list' },
};

type ListField = 'include' | 'exclude' | 'spellingIgnore' | 'customSearch' | 'customExtraction';

/** The rule name of a custom rule line (before its first colon). */
const ruleName = (line: string) => line.slice(0, Math.max(0, line.indexOf(':'))).trim().toLowerCase();

/** The list editor's settings for each list field: the custom rules use their parsers and unique names. */
function listEditorProps(field: ListField, options: CrawlOptions): Pick<React.ComponentProps<typeof PatternListEditor>, 'validate' | 'hint' | 'noun' | 'max' | 'words'> {
  if (field === 'include' || field === 'exclude') return {};
  if (field === 'spellingIgnore') {
    return { noun: 'words', words: true, max: MAX_IGNORED, hint: 'Names and jargon the spelling check accepts, in any case', validate: ignoreEntryError };
  }
  const parser = field === 'customSearch' ? parseSearchRule : parseExtractionRule;
  const otherList = field === 'customSearch' ? options.customExtraction : options.customSearch;
  return {
    noun: 'rules',
    max: MAX_RULES,
    hint: field === 'customSearch'
      ? 'Name: contains text   Name: !contains /regex/i   (counts matches in the HTML)'
      : 'Name: text .css   html .css   attr .css @attribute   count .css   regex /re/s',
    validate: (value, others) => {
      const parsed = parser(value);
      if (typeof parsed === 'string') return parsed;
      const name = parsed.name.toLowerCase();
      if ([...others, ...otherList].some((line) => ruleName(line) === name)) return `Another custom rule is named "${parsed.name}"`;
      return null;
    },
  };
}

const LABEL_WIDTH = 30;
const SIDEBAR_WIDTH = 16;
const SIZE_ERROR = 'Size must be WIDTHxHEIGHT, 200–4000 px each';

/** Below this many terminal rows the fields are listed without blank lines between them. */
const COMPACT_BELOW_ROWS = 26;

export const Options: React.FC<OptionsProps> = ({ options, onClose, isActive, mode = 'edit', note, saving }) => {
  const [currentOptions, setCurrentOptions] = useState<CrawlOptions>({ ...options });
  // A short terminal drops the blank lines between fields, so a five-field section still fits in 20 rows.
  const compact = (useTerminalSize().rows || 24) < COMPACT_BELOW_ROWS;
  const [section, setSection] = useState<OptionsSection>('crawl');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [editBuffer, setEditBuffer] = useState('');
  const [listField, setListField] = useState<ListField | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [footer, setFooter] = useState<Footer | null>(null);

  const sectionKeys = OPTIONS_SECTIONS.find((s) => s.id === section)!.fields;
  const locked = (key: FieldKey) => fieldLocked(key, mode, currentOptions);

  // An error message clears itself after 3 seconds.
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 3000);
    return () => clearTimeout(timer);
  }, [error]);

  /** Applies the edit buffer to a field. Returns false (and shows an error) when the value is invalid. */
  const commitEdit = (key: FieldKey): boolean => {
    const type = FIELDS[key].type;
    if (type === 'viewport') {
      const size = parseViewportSize(editBuffer);
      if (!size) {
        setError(SIZE_ERROR);
        return false;
      }
      setCurrentOptions((prev) => ({ ...prev, viewport: { preset: 'custom', ...size } }));
    } else if (key === 'renderWaitMs') {
      const parsed = parseRenderWait(editBuffer);
      if (!parsed.ok) {
        setError(parsed.error);
        return false;
      }
      setCurrentOptions((prev) => ({ ...prev, renderWaitMs: parsed.value }));
    } else if (type === 'number') {
      const num = parseInt(editBuffer, 10);
      setCurrentOptions((prev) => ({ ...prev, [key]: isNaN(num) ? 0 : num }));
    } else {
      setCurrentOptions((prev) => ({ ...prev, [key]: editBuffer }));
    }
    setError(null);
    return true;
  };

  /** ←/→ on a multi-value field. */
  const stepField = (key: FieldKey, dir: 1 | -1) => {
    switch (FIELDS[key].type) {
      case 'scope':
        setCurrentOptions((prev) => ({ ...prev, crawlScope: toggleCrawlScope(prev.crawlScope) }));
        break;
      case 'boolean':
        setCurrentOptions((prev) => ({ ...prev, [key]: !prev[key] }));
        break;
      case 'screenshots':
        setCurrentOptions((prev) => ({ ...prev, screenshots: stepScreenshots(prev.screenshots, dir) }));
        break;
      case 'viewport':
        setCurrentOptions((prev) => ({ ...prev, viewport: stepViewport(prev.viewport, dir) }));
        break;
      default:
        // ←/→ on the User-Agent field cycles the presets (UA string and robots.txt token together).
        if (key === 'userAgent') setCurrentOptions((prev) => ({ ...prev, ...cyclePreset(prev, dir) }));
    }
  };

  /** Run a save and show its result, or why it failed. */
  const trySave = (save: () => Footer) => {
    try {
      setFooter(save());
    } catch (err) {
      setFooter({ kind: 'message', text: err instanceof Error ? err.message : String(err), error: true });
    }
  };

  const saveToFile = (to: OptionsSaving, path: string, replace: boolean) => trySave(() =>
    to.saveFile(path, currentOptions, replace) === 'exists'
      ? { kind: 'replace', path }
      : { kind: 'message', text: `Saved to ${path}`, error: false });

  useInput((input, key) => {
    if (!isActive || listField) return;

    if (saving && footer?.kind === 'path') {
      const path = footer.path.trim();
      if (key.escape || (key.return && path === '')) setFooter(null);
      else if (key.return) saveToFile(saving, path, false);
      else if (key.backspace || key.delete) setFooter({ kind: 'path', path: footer.path.slice(0, -1) });
      else setFooter({ kind: 'path', path: footer.path + typedText(input, key) });
      return;
    }
    if (saving && footer?.kind === 'replace') {
      if (input.toLowerCase() === 'y') saveToFile(saving, footer.path, true);
      else setFooter(null);
      return;
    }
    if (footer) setFooter(null);

    const fieldKey = sectionKeys[selectedIndex];

    if (isEditing) {
      if (key.escape || key.return) {
        // An invalid value keeps the field open with what was typed, so it can be corrected.
        if (key.return && fieldKey && !commitEdit(fieldKey)) return;
        if (key.escape) setError(null);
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
    } else if (saving && input === 's' && !key.ctrl && !key.meta) {
      setFooter({ kind: 'path', path: '' });
    } else if (saving && mode === 'edit' && input === 'd' && !key.ctrl && !key.meta) {
      trySave(() => {
        saving.saveDefaults(currentOptions);
        return { kind: 'message', text: 'Saved as your defaults', error: false };
      });
    } else if (key.tab) {
      setSection((prev) => nextSection(prev, key.shift ? -1 : 1));
      setSelectedIndex(0);
      setError(null);
    } else if (key.upArrow) {
      setSelectedIndex(prev => (prev > 0 ? prev - 1 : sectionKeys.length - 1));
    } else if (key.downArrow) {
      setSelectedIndex(prev => (prev < sectionKeys.length - 1 ? prev + 1 : 0));
    } else if (key.leftArrow || key.rightArrow) {
      if (fieldKey && !locked(fieldKey)) stepField(fieldKey, key.rightArrow ? 1 : -1);
    } else if (key.return) {
      if (!fieldKey || locked(fieldKey)) return;
      const type = FIELDS[fieldKey].type;
      if (type === 'list') {
        setListField(fieldKey as ListField);
      } else if (type === 'scope' || type === 'boolean') {
        stepField(fieldKey, 1);
      } else if (type === 'viewport') {
        if (currentOptions.viewport.preset !== 'custom') return;
        setIsEditing(true);
        setEditBuffer(`${currentOptions.viewport.width}x${currentOptions.viewport.height}`);
      } else if (type === 'number' || type === 'text') {
        setIsEditing(true);
        setEditBuffer(String(currentOptions[fieldKey]));
      }
    }
  }, { isActive: isActive && !listField });

  if (listField) {
    return (
      <PatternListEditor
        title={FIELDS[listField].label}
        patterns={currentOptions[listField]}
        isActive={isActive}
        {...listEditorProps(listField, currentOptions)}
        onClose={(patterns) => {
          setCurrentOptions((prev) => ({ ...prev, [listField]: patterns }));
          setListField(null);
        }}
      />
    );
  }

  const rawValueText = (key: FieldKey): string => {
    const o = currentOptions;
    switch (key) {
      case 'renderJs': return renderJsLabel(o.renderJs);
      case 'screenshots': return screenshotLabel(o.screenshots);
      case 'viewport': return viewportLabel(o.viewport);
      case 'crawlScope': return crawlScopeLabel(o.crawlScope);
      case 'include':
      case 'exclude': return `${o[key].length} pattern${o[key].length === 1 ? '' : 's'}`;
      case 'spellingIgnore': return `${o[key].length} word${o[key].length === 1 ? '' : 's'}`;
      case 'customSearch':
      case 'customExtraction': return `${o[key].length} rule${o[key].length === 1 ? '' : 's'}`;
      default:
        return FIELDS[key].type === 'boolean' ? (o[key] ? 'Yes' : 'No') : displayOptionValue(o[key]);
    }
  };

  // Every shown value is made terminal-safe: stored options may come from someone else's database.
  const valueText = (key: FieldKey): string => displayOptionValue(rawValueText(key));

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
        <Text wrap="truncate-end">
          <Text bold color="green">Crawl Options</Text>
          {saving && <Text color="gray"> · Settings: {sanitizeForTerminal(saving.label(currentOptions))}</Text>}
        </Text>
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

      <Box flexDirection="row">
        <Box
          width={SIDEBAR_WIDTH}
          flexShrink={0}
          flexDirection="column"
          borderStyle="single"
          borderColor="gray"
          borderTop={false}
          borderBottom={false}
          borderLeft={false}
        >
          {OPTIONS_SECTIONS.map((s) => (
            <Text key={s.id} color={s.id === section ? 'cyan' : undefined} bold={s.id === section}>
              {s.id === section ? '▸ ' : '  '}{s.label}
            </Text>
          ))}
        </Box>

        <Box flexDirection="column" gap={compact ? 0 : 1} marginLeft={1}>
          {sectionKeys.map((key, index) => {
            const isSelected = index === selectedIndex;
            const isFieldEditing = isSelected && isEditing;
            const isLocked = locked(key);

            return (
              <Box key={key} flexDirection="row">
                <Box width={2} justifyContent="flex-end" marginRight={1}>
                  {isSelected && <Text color="cyan">{'>'}</Text>}
                </Box>

                <Box width={LABEL_WIDTH}>
                  <Text color={isLocked ? 'gray' : isSelected ? 'cyan' : undefined} bold={isSelected} wrap="truncate-end">
                    {key === 'userAgent' ? userAgentLabel(currentOptions) : FIELDS[key].label}:
                  </Text>
                </Box>

                <Box flexShrink={1}>
                  {isFieldEditing ? (
                    <Text backgroundColor="blue" color="white">
                      {displayOptionValue(editBuffer)}_
                    </Text>
                  ) : (
                    <Text color={isLocked ? 'gray' : 'white'} wrap="truncate-end">
                      {valueText(key)}
                    </Text>
                  )}
                </Box>
              </Box>
            );
          })}
          {section === 'requests' && (
            <Text color="gray" wrap="truncate-end">{'   '}Credentials: {sanitizeForTerminal(authLabel(currentOptions.auth))}</Text>
          )}
          {section === 'browser' && currentOptions.renderJs && (
            <Text color="gray">{BROWSER_MEMORY_NOTE}</Text>
          )}
          {error && <Text color="red">{error}</Text>}
        </Box>
      </Box>

      <Box marginTop={2} borderStyle="single" borderColor="gray" paddingX={1}>
        {footer === null ? (
          <Text color="gray">
            Tab/Shift+Tab: section • ↑↓: field • Enter: edit/toggle • ←/→: change value
            {saving && ' • s: save to file'}{saving && mode === 'edit' && ' • d: save as my defaults'}
            {' • '}Esc: {mode === 'read-only' ? 'Close' : mode === 'edit' ? 'Close & keep' : 'Close & Save'}
          </Text>
        ) : footer.kind === 'path' ? (
          <>
            <Box flexShrink={0}><Text>Save to file: </Text></Box>
            <Text color="cyan" wrap="truncate-start">{sanitizeForTerminal(footer.path)}_</Text>
          </>
        ) : footer.kind === 'replace' ? (
          <Text color="yellow" wrap="truncate-middle">Replace {sanitizeForTerminal(basename(footer.path))}? y/N</Text>
        ) : (
          <Text color={footer.error ? 'red' : 'green'} wrap="truncate-middle">{sanitizeForTerminal(footer.text)}</Text>
        )}
      </Box>
    </Box>
  );
};
