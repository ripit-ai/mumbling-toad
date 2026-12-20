import { existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Box, useApp, useInput, Text as InkText } from 'ink';
import { useTerminalSize } from './hooks/use-terminal-size.js';
import { Prompt } from './components/prompt.js';
import { Sidebar, type SidebarHandle } from './components/sidebar.js';
import { StatusBar, getHintsText, pauseToggleRefusal } from './components/status-bar.js';
import { Table, type TableHandle } from './components/table.js';
import { useRefreshVersion } from './components/refresh-version.js';
import { Options, type OptionsSaving } from './components/options.js';
import { installBrowser, probeBrowser } from './browser/install.js';
import { BrowserPrompt } from './components/browser-prompt.js';
import { Checking } from './components/checking.js';
import { SessionsScreen } from './components/sessions-screen.js';
import { maxPagesMessage, runtimeOverrides, type OptionsMode } from './components/options-mode.js';
import { PageDetail } from './components/page-detail.js';
import { ConsolePanel } from './components/console-panel.js';
import { TabLine } from './components/tab-line.js';
import { SearchBox } from './components/search-box.js';
import { ChoiceMenu } from './components/choice-menu.js';
import { ImagesView } from './components/images-view.js';
import { CustomView } from './components/custom-view.js';
import { CompareView } from './components/compare-view.js';
import { baselineOptions, compareHeader, COMPARE_KINDS } from './components/compare-view-model.js';
import { kindCount, type CompareKind } from './storage/compare.js';

/** While crawling, the Compare view's whole-session comparison is re-run at most this often. */
const COMPARE_REFRESH_INTERVAL_MS = 10_000;
import { customColumns, customFilterFor, type CustomColumn } from './components/custom-view-model.js';
import { newStructureMemory, StructureView } from './components/structure-view.js';
import { MAX_FOLDER_ENTRIES, refreshInterval } from './components/structure-view-model.js';
import { IssuesView } from './components/issues-view.js';
import { issueRows } from './components/issues-view-model.js';
import {
  EXPORT_CHOICES,
  QUICK_FILTERS,
  applyQuickFilter,
  canFollow,
  clearFilters,
  nextSort,
  pagesExportMessage,
  viewForKey,
  type ExportChoice,
  type QuickFilter,
  type View,
} from './components/view-state.js';
import { hasFilters, isDefaultQuery, type PageQuery } from './storage/page-query.js';
import { ISSUE_BY_ID } from './analysis/issues/registry.js';
import { CrawlEngine } from './crawler/engine.js';
import type { CrawlStats, PageData, CrawlOptions, OnStatsUpdate, OnCrawlComplete, OnCrawlError } from './crawler/types.js';
import { resolveUserPath, saveConfigFile, savePersonalConfig } from './config/files.js';
import { personalConfigPath } from './config/paths.js';
import { prepareCredentials } from './credentials/prepare.js';
import type { Credentials } from './credentials/resolve.js';
import { authForCrawl, LIST_SITE, siteOf, siteOfSession } from './credentials/site.js';
import { readAuthFile, type AuthSetting } from './credentials/spec.js';
import { BUILT_IN_SETTINGS, PERSONAL_SOURCE, sourceLabel, type Settings } from './config/settings.js';
import type { Store } from './storage/store.js';
import type { SessionRecord } from './storage/sessions.js';
import { rebuildStats } from './storage/stats.js';
import type { LaunchPlan } from './sessions/launch.js';
import { countPending, createListSession, createSession, prepareResume, prepareRestart, recoverFailedStart, type RuntimeOverrides } from './sessions/lifecycle.js';
import { describeUrlList, fetchSitemapUrls, loadUrlList, type LoadedList } from './sessions/url-list.js';
import { normalizeUrl } from './utils.js';
import {
  exportChoice,
  exportCompare,
  exportStructure,
  exportCustom,
  exportImages,
  exportIssues,
  exportResults,
} from './export/index.js';
import { runAnalyses, type AnalysisProgress } from './analysis/index.js';
import { SessionLockedError } from './storage/sessions.js';
import { ConsoleMessage, startCapture, stopCapture } from './console-capture.js';
import { useMouse } from './hooks/use-mouse.js';
import { type MouseEvent } from './mouse-parser.js';
import { type DebugLevel, initDebugLog, closeDebugLog, writeDebugLog } from './debug-logger.js';

interface AppProps {
  /** The open crawl database. */
  store: Store;
  /**
   * What to do at start-up. For `resume` / `restart` the CLI has already taken the session lock (so a
   * second terminal is refused up front); the app shows the runtime-only Options step, then calls
   * `prepareResume` / `prepareRestart` with the edited values, and the engine takes over the lock.
   */
  launch: LaunchPlan;
  /** A list loaded by the command line (`--list`): crawled in list mode at start-up. */
  list?: LoadedList;
  /** Settings for a new crawl, and where they came from. */
  settings?: Settings;
  /** Where "save as my defaults" writes. */
  personalPath?: string;
  debugLevel?: DebugLevel;
  /** Finds and downloads the browser that renders JavaScript. */
  browser?: { probe: typeof probeBrowser; install: typeof installBrowser };
}

const BROWSER = { probe: probeBrowser, install: installBrowser };

type AppState = 'idle' | 'prompting' | 'preparing' | 'browser' | 'checking' | 'crawling' | 'finished';

/** States before a crawl, with a screen of their own that has the keyboard. */
const isDialog = (state: AppState): boolean => state === 'prompting' || state === 'preparing' || state === 'browser' || state === 'checking';

/** An issue's title for the tab line's filter chain; an unknown id shows as itself. */
const issueTitle = (id: string): string => ISSUE_BY_ID.get(id)?.title ?? id;

/** `q` with `search` set to `value`, or without a search when `value` is blank. */
function withSearch(q: PageQuery, value: string): PageQuery {
  const next = { ...q };
  if (value.trim() === '') delete next.search;
  else next.search = value;
  return next;
}

/** A resume or restart waiting on its runtime-only Options step. */
interface PendingStart {
  kind: 'resume' | 'restart';
  id: number;
  /** Where to go if it can't start: the sessions screen, or a read-only view (CLI launch). */
  from: 'sessions' | 'launch';
  note?: string;
}

const INITIAL_STATS: CrawlStats = {
  pagesCrawled: 0,
  pagesInQueue: 0,
  errors: 0,
  blockedByRobots: 0,
  startTime: 0,
  endTime: 0,
  uniqueUrlsFound: 0,
  indexableCount: 0,
  nonIndexableCount: 0,
  statusCodes: {},
  contentTypes: {},
  depths: {},
  totalResponseTimeMs: 0,
  pausedDurationMs: 0,
};

/** Shown on the Options step of a resume whose session has already fetched as many pages as its max allows. */
function maxPagesNote(store: Store, id: number, kind: 'resume' | 'restart'): string | undefined {
  const session = store.sessions.get(id);
  if (!session || kind !== 'resume' || store.pages.countFetched(id) < session.options.maxPages) return undefined;
  return maxPagesMessage(id, session.options.maxPages);
}

const sessionSource = (id: number): string => `session ${id}`;

/** Run a save; its error drops the leading path, which the person just typed or never chose. */
function saving(path: string, save: () => void): void {
  try {
    save();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message.startsWith(`${path}: `) ? message.slice(path.length + 2) : message, { cause: err });
  }
}

/** Start-up state for a launch plan; an existing session is read once from the store. */
function initialFromLaunch(store: Store, launch: LaunchPlan, settings: Settings, list?: LoadedList) {
  if (!('id' in launch) || launch.kind === 'delete') {
    const initialUrl = launch.kind === 'new' ? (list?.urls[0] ?? launch.url) : undefined;
    return {
      state: (!initialUrl ? 'prompting' : settings.options.auth || settings.options.renderJs ? 'checking' : 'crawling') as AppState,
      sessionId: undefined,
      targetUrl: initialUrl,
      options: settings.options,
      source: settings.source,
      stats: INITIAL_STATS,
      pageCount: 0,
      pending: null as PendingStart | null,
    };
  }
  const session = store.sessions.get(launch.id);
  if (!session) throw new Error(`Session ${launch.id} not found`);
  const pending: PendingStart | null =
    launch.kind === 'open' ? null : { kind: launch.kind, id: launch.id, from: 'launch', note: maxPagesNote(store, launch.id, launch.kind) };
  return {
    // `open` browses a stored session without an engine; resume and restart choose runtime options first.
    state: (launch.kind === 'open' ? 'finished' : 'preparing') as AppState,
    pending,
    sessionId: session.id,
    targetUrl: session.startUrl,
    options: session.options,
    source: sessionSource(session.id),
    stats: rebuildStats(store, session.id, countPending(store, session.id)),
    pageCount: store.pages.count(session.id),
  };
}

export const App: React.FC<AppProps> = ({ store, launch, list, settings = BUILT_IN_SETTINGS, personalPath = personalConfigPath(), debugLevel, browser = BROWSER }) => {
  const { exit } = useApp();
  const terminal = useTerminalSize();
  const [initial] = useState(() => initialFromLaunch(store, launch, settings, list));
  // The list of a list crawl about to start (from the command line or a file given at the prompt).
  const [targetList, setTargetList] = useState<LoadedList | undefined>(list);
  // Sessions created in the app are crawled from their start URL; launched sessions continue.
  const [startMode, setStartMode] = useState<'new' | 'resume'>(launch.kind === 'new' ? 'new' : 'resume');
  const [pending, setPending] = useState<PendingStart | null>(initial.pending);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [sessionsMessage, setSessionsMessage] = useState('');
  const initialUrl = launch.kind === 'new' ? (list?.urls[0] ?? launch.url) : undefined;
  const [state, setState] = useState<AppState>(initial.state);
  const [stats, setStats] = useState<CrawlStats>(initial.stats);
  const [sessionId, setSessionId] = useState<number | undefined>(initial.sessionId);
  // Row count and a version bumped on every write: the table reads its window from the store.
  const [pageCount, setPageCount] = useState(initial.pageCount);
  const [dataVersion, setDataVersion] = useState(0);
  const [options, setOptions] = useState<CrawlOptions>(initial.options);
  // What `options` started as, and where that came from: Options shows it, and whether it was edited since.
  const [baseSettings, setBaseSettings] = useState<Pick<Settings, 'options' | 'source'>>({ options: initial.options, source: initial.source });
  const [optionsOpen, setOptionsOpen] = useState(false);
  // The next crawl's credentials, once the site has accepted them. Kept out of state, which may be shown or logged.
  const credentialsRef = useRef<Credentials | null>(null);
  /** Where the credentials in `options` belong (a host, or LIST_SITE); null until a crawl uses them. */
  const credentialSiteRef = useRef<string | null>(initial.options.auth && initial.sessionId !== undefined ? siteOfSession(store.sessions.get(initial.sessionId)!) : null);
  const [checkDetails, setCheckDetails] = useState('');
  /** The question about the missing browser, while state is `browser`; null while looking for it. */
  const [browserQuestion, setBrowserQuestion] = useState<Omit<React.ComponentProps<typeof BrowserPrompt>, 'install'> | null>(null);
  /** This crawl goes without the rendering its settings ask for: the next one asks again. */
  const renderingSkippedRef = useRef(false);
  const checkRef = useRef<AbortController | null>(null);
  const [promptMessage, setPromptMessage] = useState<string | undefined>(undefined);
  const [promptValue, setPromptValue] = useState('');
  const [promptOptionsOpen, setPromptOptionsOpen] = useState(false);
  const [targetUrl, setTargetUrl] = useState<string | undefined>(initial.targetUrl);
   const [exportMessage, setExportMessage] = useState<string>('');
   const [errorMessage, setErrorMessage] = useState<string>('');
   const [consoleMessages, setConsoleMessages] = useState<ConsoleMessage[]>([]);
   const [consoleOpen, setConsoleOpen] = useState(false);
   const [isPaused, setIsPaused] = useState(false);
   const [focusedPanel, setFocusedPanel] = useState<'table' | 'sidebar'>('table');
   const [statsVisible, setStatsVisible] = useState(true);
   const [detailPage, setDetailPage] = useState<PageData | null>(null);
   // Progress of a running analysis (after a natural finish, or started with `a`); null when none runs.
   const [analysis, setAnalysis] = useState<AnalysisProgress | null>(null);
   const analyzingRef = useRef(false);
   // The Pages view's filters and sort, and the text inputs that own the keyboard while open.
   const [view, setView] = useState<View>('pages');
   const [query, setQuery] = useState<PageQuery>({});
   const [searchOpen, setSearchOpen] = useState(false);
   const [menu, setMenu] = useState<'filter' | 'export' | 'custom-filter' | 'baseline' | 'compare-kind' | null>(null);
   /** The Compare view's baseline session (chosen with C), and which of its rows it lists. */
   const [baselineId, setBaselineId] = useState<number | null>(null);
   const [compareKind, setCompareKind] = useState<CompareKind>('changes');
   /** The Custom view's filter: the rule column whose hits it shows. */
   const [customFilter, setCustomFilter] = useState<CustomColumn | null>(null);
   const textInputOpen = searchOpen || menu !== null;
   // During a crawl, a filtered or sorted query, the Issues counts and the Images list cost tens of
   // milliseconds a read at 100k pages: they re-read after writes at most once a second. The default view
   // follows every flush.
   const refreshVersion = useRefreshVersion(dataVersion, state === 'crawling' && (!isDefaultQuery(query) || view !== 'pages'));
  
   const engineRef = useRef<CrawlEngine | null>(null);
   const tableRef = useRef<TableHandle | null>(null);
   const sidebarRef = useRef<SidebarHandle | null>(null);

  const termWidth = terminal.columns || 120;
  const MIN_WIDTH = 100;

  const CONSOLE_PANEL_HEIGHT = 11;
  const STATUS_BAR_HEIGHT = 2;
  const TAB_LINE_HEIGHT = 1;
  const SEARCH_BOX_HEIGHT = 1;
  const tableAvailableHeight =
    (terminal.rows || 24) - STATUS_BAR_HEIGHT - TAB_LINE_HEIGHT - (searchOpen ? SEARCH_BOX_HEIGHT : 0);

  // Engine callbacks
  const onPagesWritten = (total: number) => {
    setPageCount(total);
    setDataVersion(v => v + 1);
  };

  const onStatsUpdate: OnStatsUpdate = (newStats) => {
    // Direct state update (already throttled by engine at 500ms)
    setStats(newStats);
  };

   const onCrawlComplete: OnCrawlComplete = (finalStats) => {
     setStats(finalStats);
     setIsPaused(false);
     setAnalysis(null);
     // The analyses that ran before completion changed rows (inlink counts).
     setDataVersion(v => v + 1);
     setState('finished');
   };

   const onCrawlError: OnCrawlError = (error, url) => {
     const message = url ? `Error crawling ${url}: ${error.message}` : `Error: ${error.message}`;
     writeDebugLog('error', message);
     setErrorMessage(message);
     setTimeout(() => setErrorMessage(''), 5000);
     setConsoleMessages(prev => [...prev, {
       timestamp: Date.now(),
       level: 'error',
       message,
     } as ConsoleMessage].slice(-100));
   };

  // Create and start engine when entering crawling state
  useEffect(() => {
    if (state !== 'crawling' || engineRef.current) return;
    if (sessionId === undefined) {
      // A new session is created when its crawl starts (not when the app opens); setting its id
      // re-runs this effect, which then starts the engine.
      if (targetList) {
        let session: SessionRecord;
        try {
          session = createListSession(store, targetList.urls, targetList.source, options);
        } catch (err) {
          setTargetList(undefined);
          onCrawlError(err instanceof Error ? err : new Error(String(err)));
          setState('prompting');
          return;
        }
        // Used up: the list is in the database now, and the next crawl from the prompt is not this list.
        setTargetList(undefined);
        setConsoleMessages(prev => [...prev, {
          timestamp: Date.now(), level: 'log', message: `${describeUrlList(targetList)} from ${targetList.source}`,
        } as ConsoleMessage].slice(-100));
        setPageCount(0);
        setSessionId(session.id);
        return;
      }
      if (!targetUrl) return;
      let startUrl: string;
      try {
        startUrl = normalizeUrl(targetUrl);
      } catch {
        onCrawlError(new Error(`Invalid URL: ${targetUrl}`));
        return;
      }
      const session = createSession(store, startUrl, options);
      setPageCount(0);
      setSessionId(session.id);
      return;
    }
    // The crawl could not start (or its setup failed): report it, leave the crawling state and make
    // sure the session row isn't left `running`.
    const startFailed = (engine: CrawlEngine | null, err: unknown) => {
      if (engineRef.current === engine) engineRef.current = null;
      onCrawlError(recoverFailedStart(store, sessionId, err));
      setIsPaused(false);
      try {
        setStats(rebuildStats(store, sessionId, countPending(store, sessionId)));
      } catch {
        // Keep the stats shown so far (e.g. the session row is gone).
      }
      setState('finished');
    };
    /** A crawl that was ending when `q` left it reports on until it is done: by then the screen is not its own. */
    const whileShown = <A extends unknown[]>(report: (...args: A) => void) => (...args: A) => {
      if (engineRef.current === engine) report(...args);
    };
    let engine: CrawlEngine | null = null;
    try {
      engine = engineRef.current = new CrawlEngine(
        store,
        sessionId,
        {
          onPagesWritten: whileShown(onPagesWritten),
          onStatsUpdate: whileShown(onStatsUpdate),
          onCrawlComplete: whileShown(onCrawlComplete),
          onCrawlError,
          onAnalysisProgress: whileShown(setAnalysis),
          onLogMessage: (level, message) => {
            const normalized = level.toLowerCase();
            const mappedLevel: ConsoleMessage['level'] = normalized === 'error'
              ? 'error'
              : normalized === 'warning'
                ? 'warn'
                : 'log';
            
            // Write to debug log file
            const debugLogLevel = normalized === 'error' ? 'error'
              : normalized === 'warning' ? 'warning'
              : normalized === 'info' ? 'info'
              : 'debug';
            writeDebugLog(debugLogLevel, message);
            
            setConsoleMessages(prev => [...prev, {
              timestamp: Date.now(),
              level: mappedLevel,
              message,
            }].slice(-100));
          },
          debugLevel,
          credentials: credentialsRef.current,
        }
      );

      const started = engine;
      started.start(startMode).catch((err: unknown) => startFailed(started, err));
    } catch (err) {
      startFailed(engineRef.current, err);
    }

    // Cleanup on unmount
    return () => {
      if (engineRef.current) {
        engineRef.current.abort();
        engineRef.current = null;
      }
    };
    // Not keyed on `options`: closing Options mid-crawl must not abort and restart the crawl.
  }, [state, sessionId]);

  // Initialize start time if we start immediately
  useEffect(() => {
    if (initialUrl) {
      setStats(prev => ({ ...prev, startTime: Date.now(), endTime: 0 }));
    }
  }, [initialUrl]);

  const handleShutdown = () => {
    if (engineRef.current) {
      engineRef.current.abort();
      engineRef.current = null;
    }
    try {
      // Quit during the Options step: the CLI took this lock but no engine owns it yet.
      // Only a CLI launch took the lock itself; the sessions screen never locked anything.
      if (pending?.from === 'launch') store.sessions.releaseLock(pending.id);
      store.close();
    } catch {
      // Exiting anyway; the abort above already flushed and saved the session.
    }
    
    exit();
    process.stdout.write('\x1b[?1003l\x1b[?1006l');
    process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
    process.exit(0);
  };

  /**
   * `q`: back to the URL prompt (Esc there quits). A running crawl is stopped and saved, as quitting does,
   * and can be resumed from the sessions screen. The Options values stay for the next crawl.
   */
  const backToPrompt = () => {
    if (engineRef.current) {
      engineRef.current.abort();
      engineRef.current = null;
    }
    setIsPaused(false);
    setAnalysis(null);
    setDetailPage(null);
    setOptionsOpen(false);
    setFocusedPanel('table');
    setView('pages');
    setQuery({});
    setSearchOpen(false);
    setMenu(null);
    setSessionId(undefined);
    setTargetUrl(undefined);
    setTargetList(undefined);
    setCustomFilter(null);
    setBaselineId(null);
    setCompareKind('changes');
    setStats(INITIAL_STATS);
    setPageCount(0);
    setDataVersion(v => v + 1);
    setStartMode('new');
    if (renderingSkippedRef.current) {
      renderingSkippedRef.current = false;
      setOptions(prev => ({ ...prev, renderJs: true }));
    }
    setState('prompting');
  };

  useEffect(() => {
    const sigintHandler = () => {
      process.stdout.write('\x1b[?1003l\x1b[?1006l');
      handleShutdown();
    };
    
    const uncaughtHandler = (error: Error) => {
      process.stdout.write('\x1b[?1003l\x1b[?1006l');
      console.error('Uncaught exception:', error);
      process.exit(1);
    };
    
    process.on('SIGINT', sigintHandler);
    process.on('SIGTERM', sigintHandler);
    process.on('uncaughtException', uncaughtHandler);
    
    return () => {
      process.removeListener('SIGINT', sigintHandler);
      process.removeListener('SIGTERM', sigintHandler);
      process.removeListener('uncaughtException', uncaughtHandler);
    };
  }, []);

  const mouseActive = !isDialog(state) && !optionsOpen && !promptOptionsOpen;
  useEffect(() => {
    if (mouseActive) {
      process.stdout.write('\x1b[?1003h\x1b[?1006h');
    } else {
      process.stdout.write('\x1b[?1003l\x1b[?1006l');
    }
    return () => {
      process.stdout.write('\x1b[?1003l\x1b[?1006l');
    };
  }, [mouseActive]);

  useEffect(() => {
    if (debugLevel) {
      initDebugLog(debugLevel);
    }
    
    return () => {
      closeDebugLog();
    };
  }, [debugLevel]);

  useEffect(() => {
    startCapture((msg) => {
      setConsoleMessages(prev => [...prev, msg].slice(-100));
      
      // Write to debug log file
      const debugLogLevel = msg.level === 'log' ? 'info' : msg.level === 'warn' ? 'warning' : 'error';
      writeDebugLog(debugLogLevel, msg.message);
    });

    return () => {
      stopCapture();
    };
  }, []);

   useInput((input, key) => {
      if (input === 'q') {
        backToPrompt();
      }
      if (key.tab && statsVisible) {
        setFocusedPanel(prev => prev === 'table' ? 'sidebar' : 'table');
      }
      if (input === 's') {
        toggleStats();
      }
      if (input === 'e' && pageCount > 0) {
       runExport();
     }
     if (input === 'E' && sessionId !== undefined) {
       setMenu('export');
     }
     if (input === 'C' && sessionId !== undefined) {
       setMenu('baseline');
     }
     if (input === 'o' && !optionsOpen) {
       setOptionsOpen(true);
     }
     if (input === 'c') {
       setConsoleOpen(prev => !prev);
     }
     if (input === 'p' && engineRef.current) {
       togglePause(engineRef.current);
     }
     if (input === 'a') {
       runAnalysisNow();
     }
     const nextView = viewForKey(input);
     if (nextView) {
       setView(nextView);
       if (nextView === 'compare' && baselineId === null && sessionId !== undefined) setMenu('baseline');
     }
     if (view === 'compare' && input === 'F' && baselineId !== null) {
       setMenu('compare-kind');
     }
     if (input === 'x') {
       setQuery(clearFilters);
     }
     if (view === 'pages') {
       if (input === '/') {
         setSearchOpen(true);
       }
       if (input === 'F') {
         setMenu('filter');
       }
       if (input === 'S') {
         applyNextSort();
       }
     }
     if (view === 'custom' && input === 'F' && customCols.length > 0) {
       setMenu('custom-filter');
     }
     // While the search box or a menu is open, it owns the keyboard.
   }, { isActive: !isDialog(state) && !optionsOpen && !detailPage && !textInputOpen });

  /** Show `message` in the status bar for 3 s. */
  const flash = (message: string) => {
    setExportMessage(message);
    setTimeout(() => setExportMessage(''), 3000);
  };

  /** `S`: the next sort; says so when it turns follow off. */
  const applyNextSort = () => {
    const next = nextSort(query);
    setQuery(next);
    if (canFollow(query) && !canFollow(next)) flash('Follow is off while sorted');
  };

  /** `p`: pause or resume the crawl, unless an `a` analysis must finish first (pauseToggleRefusal). */
  const togglePause = (engine: CrawlEngine) => {
    const refusal = pauseToggleRefusal(engine.isPaused, analyzingRef.current);
    if (refusal) {
      setExportMessage(refusal);
      setTimeout(() => setExportMessage(''), 3000);
      return;
    }
    engine.togglePause();
    setIsPaused(engine.isPaused);
  };

  /** Run an export of the shown session; `write` returns the path and the flash message for its file name. */
  const exportWith = (write: (id: number, domain: string) => { path: string; message: (name: string) => string }) => {
    if (sessionId === undefined) return;
    try {
      const { path, message } = write(sessionId, targetUrl || 'crawl');
      flash(message(basename(path)));
    } catch (err) {
      onCrawlError(err instanceof Error ? err : new Error(String(err)));
    }
  };

  /**
   * `e`: in Pages, the current query's rows as CSV and JSON; in Issues (Images), every issue (image) row as CSV. The Pages
   * count is the query's `total` re-read after flushing the write buffer (as the export does), so during a
   * live crawl it matches the rows in the file rather than the last render.
   */
  const runExport = () => {
    exportWith((id, domain) => {
      if (view === 'issues') return { path: exportIssues(store, id, domain), message: (name) => `Exported to ${name}` };
      if (view === 'images') return { path: exportImages(store, id, domain), message: (name) => `Exported to ${name}` };
      if (view === 'custom') return { path: exportCustom(store, id, domain), message: (name) => `Exported to ${name}` };
      if (view === 'structure') return { path: exportStructure(store, id, domain), message: (name) => `Exported to ${name}` };
      if (view === 'compare' && baselineId !== null) {
        return { path: exportCompare(store, id, baselineId, domain), message: (name) => `Exported to ${name}` };
      }
      store.buffer.flush();
      const rows = isDefaultQuery(query) ? total : store.pages.count(id, query);
      return {
        path: exportResults(store, id, domain, undefined, query).csvPath,
        message: (name) => pagesExportMessage(name, query, rows),
      };
    });
  };

  /** An `E` menu choice: a whole-session export. */
  const runMenuExport = (choice: ExportChoice) => {
    exportWith((id, domain) => {
      const path = exportChoice(store, id, choice, domain)[0]!;
      return { path, message: (name) => `Exported to ${name}` };
    });
  };

  /**
   * `a`: re-run the analyses on the shown session when no crawl is fetching (paused, stopped, finished or
   * opened read-only). Ignored while crawling unpaused or while an analysis runs. A session another live
   * process is crawling is refused (runAnalyses throws SessionLockedError before writing anything).
   */
  const runAnalysisNow = () => {
    if (sessionId === undefined || analyzingRef.current) return;
    const engine = engineRef.current;
    if (state === 'crawling' && !(engine?.isPaused ?? false)) return;
    analyzingRef.current = true;
    const id = sessionId;
    runAnalyses(store, id, setAnalysis)
      .then(() => {
        setExportMessage('Analysis complete');
        setTimeout(() => setExportMessage(''), 3000);
      })
      .catch((err: unknown) => {
        const message = err instanceof SessionLockedError
          ? `Cannot analyze: session ${id} is being crawled by process ${err.ownerPid}`
          : `Analysis failed: ${err instanceof Error ? err.message : String(err)}`;
        onCrawlError(new Error(message));
      })
      .finally(() => {
        analyzingRef.current = false;
        setAnalysis(null);
        setDataVersion(v => v + 1);
      });
  };

  const getRows = useCallback(
    (offset: number, limit: number): PageData[] =>
      sessionId === undefined ? [] : store.pages.window(sessionId, offset, limit, query),
    [store, sessionId, query],
  );

  // Rows matching the query: the session's page count when nothing filters. A filtered count is re-read at
  // the (throttled) refresh version, not on each page count change.
  const filteredTotal = useMemo(
    () => (sessionId === undefined || isDefaultQuery(query) ? undefined : store.pages.count(sessionId, query)),
    [store, sessionId, query, refreshVersion],
  );
  const total = filteredTotal ?? pageCount;

  // The Issues view's rows: counted only while it is shown, and again after writes (throttled while crawling) or an analysis.
  const issuesList = useMemo(
    () => (view === 'issues' && sessionId !== undefined ? issueRows(store.issues.counts(sessionId)) : []),
    [store, sessionId, refreshVersion, view],
  );

  // The Images view: its row count, re-read like the Issues counts, and its window reader.
  const imageTotal = useMemo(
    () => (view === 'images' && sessionId !== undefined ? store.images.count(sessionId) : 0),
    [store, sessionId, refreshVersion, view],
  );
  const getImageRows = useCallback(
    (offset: number, limit: number) => (sessionId === undefined ? [] : store.images.window(sessionId, offset, limit)),
    [store, sessionId],
  );

  // The Custom view: the session's rule columns, its filtered and overall row counts, and its window reader.
  const customCols = useMemo(
    () => (sessionId === undefined ? [] : customColumns(store.sessions.get(sessionId)?.options ?? { customSearch: [], customExtraction: [] })),
    [store, sessionId],
  );
  const customQuery = useMemo(() => (customFilter ? customFilterFor(customFilter) : undefined), [customFilter]);
  const customTotal = useMemo(
    () => (view === 'custom' && sessionId !== undefined ? store.custom.count(sessionId, customQuery) : 0),
    [store, sessionId, refreshVersion, view, customQuery],
  );
  const customOverall = useMemo(
    () => (view === 'custom' && sessionId !== undefined && customQuery ? store.custom.count(sessionId) : customTotal),
    [store, sessionId, refreshVersion, view, customQuery, customTotal],
  );
  const getCustomRows = useCallback(
    (offset: number, limit: number) => (sessionId === undefined ? [] : store.custom.window(sessionId, offset, limit, customQuery)),
    [store, sessionId, customQuery],
  );
  // The Compare view: the summary (header and every count, one set of whole-session joins per refresh, at
  // most every COMPARE_REFRESH_INTERVAL_MS while crawling) and the chosen kind's window reader.
  const compareVersion = useRefreshVersion(dataVersion, state === 'crawling', COMPARE_REFRESH_INTERVAL_MS);
  const compareSummary = useMemo(
    () => (view === 'compare' && sessionId !== undefined && baselineId !== null ? store.compare.summary(sessionId, baselineId) : null),
    [store, sessionId, baselineId, compareVersion, view],
  );
  const compareTotal = compareSummary ? kindCount(compareSummary, compareKind) : 0;
  const getCompareRows = useCallback(
    (offset: number, limit: number) =>
      (sessionId === undefined || baselineId === null || !compareSummary
        ? []
        : store.compare.rows(sessionId, baselineId, compareKind, offset, limit, compareSummary)),
    [store, sessionId, baselineId, compareKind, compareSummary],
  );
  const baselineMenu = useMemo(
    () => (menu === 'baseline' && sessionId !== undefined ? baselineOptions(store, sessionId) : []),
    [store, sessionId, menu],
  );

  // The Structure view: its folder reader, new whenever the counts should be read again.
  const structureMemory = useMemo(newStructureMemory, [sessionId]);
  const structureVersion = useRefreshVersion(dataVersion, state === 'crawling', refreshInterval(structureMemory.cache?.ms ?? 0));
  const readFolder = useCallback(
    (folder: string | null) => (sessionId === undefined ? { entries: [], total: 0 } : store.structure.children(sessionId, folder, MAX_FOLDER_ENTRIES)),
    [store, sessionId, structureVersion],
  );

  const openPageByUrl = (url: string) => {
    const page = sessionId === undefined ? undefined : store.pages.getByUrl(sessionId, url);
    if (page) setDetailPage(page);
  };

  /** Enter on an image: the Pages view, showing only the pages that use it (other filters cleared, sort kept). */
  const drillIntoImage = (imageUrl: string) => {
    setQuery(q => ({ ...clearFilters(q), imageUrl }));
    setView('pages');
  };

  /** Enter on a folder: the Pages view, showing only what is in it (other filters cleared, sort kept). */
  const drillIntoFolder = (folder: string) => {
    setQuery(q => ({ ...clearFilters(q), folder }));
    setView('pages');
  };

  /** Enter on an issue: the Pages view, showing only the pages that have it (other filters cleared, sort kept). */
  const drillIntoIssue = (issueId: string) => {
    setQuery(q => ({ ...clearFilters(q), issueId }));
    setView('pages');
  };

  const openDetail = (page: PageData) => {
    // Re-read the full row: the table's copy may predate later writes.
    const fresh = sessionId === undefined ? undefined : store.pages.getByUrl(sessionId, page.url);
    setDetailPage(fresh ?? page);
  };

  const toggleStats = () => {
    setStatsVisible(prev => !prev);
    // A hidden sidebar can't hold focus.
    setFocusedPanel('table');
  };

  const handleMouse = (event: MouseEvent) => {
    if (event.type === 'wheel') {
      // An open search box or menu owns the input; the hidden Pages table must not scroll under Issues.
      if (textInputOpen) return;
      const delta = event.button === 64 ? -1 : 1;
      if (statsVisible && focusedPanel === 'sidebar' && sidebarRef.current) {
        sidebarRef.current.adjustScroll(delta);
      } else if (view === 'pages' && tableRef.current) {
        tableRef.current.adjustScroll(delta);
      }
      return;
    }

    if (state !== 'crawling' || textInputOpen) return;

    if (event.type === 'press') {
      const statusBarY = (terminal.rows || 24) - 2;
      if (event.y >= statusBarY) {
        const hintsText = getHintsText(isPaused);

        const MOUSE_ORIGIN = 1;
        const STATUS_BAR_PADDING = 1;
        let baseX = MOUSE_ORIGIN + STATUS_BAR_PADDING;
        if (consoleMessages.length > 0) {
          const badgeText = `[C: ${consoleMessages.length}]`;
          const badgePad = consoleOpen ? 0 : 1;
          baseX += badgeText.length + badgePad;
        }

        const hitX = event.x - baseX;

        const hitLabel = (label: string): boolean => {
          const start = hintsText.indexOf(label);
          if (start === -1) return false;
          return hitX >= start && hitX < start + label.length;
        };

        const pauseLabel = isPaused ? 'p Resume' : 'p Pause';
        if (hitLabel(pauseLabel) && engineRef.current) {
          togglePause(engineRef.current);
        } else if (hitLabel('c Console')) {
          setConsoleOpen(prev => !prev);
        } else if (hitLabel('e Export') && pageCount > 0) {
          runExport();
        } else if (hitLabel('E Exports') && sessionId !== undefined) {
          setMenu('export');
        } else if (hitLabel('q Back')) {
          backToPrompt();
        }
      }
    }
  };

  useMouse({
    isActive: mouseActive,
    onMouseEvent: handleMouse,
  });

  /** The next crawl from the prompt starts from this session's settings. */
  const adoptSessionOptions = (session: SessionRecord) => {
    renderingSkippedRef.current = false;
    setOptions(session.options);
    setBaseSettings({ options: session.options, source: sessionSource(session.id) });
    credentialSiteRef.current = session.options.auth ? siteOfSession(session) : null;
  };

  /**
   * With rendering on, make sure the browser is there before going on: ask to download a missing one.
   * `onBack` gets a message when the browser is there but can't start, none when the person went back.
   */
  const withBrowser = (
    renderJs: boolean,
    canSkip: boolean,
    onReady: (rendering: boolean) => void,
    onBack: (message?: string) => void,
  ) => {
    if (!renderJs) {
      onReady(false);
      return;
    }
    const look = () => {
      setBrowserQuestion(null);
      setState('browser');
      void browser.probe().then((found) => {
        if (found.kind === 'ready') onReady(true);
        else if (found.kind === 'broken') onBack(found.message);
        else setBrowserQuestion({ canSkip, onInstalled: look, onSkip: () => onReady(false), onBack: () => onBack() });
      });
    };
    look();
  };

  /**
   * Load the credentials and ask the site whether it accepts them, then go on; without any, go on at once.
   * `onFail` gets no message when the person cancelled.
   */
  const withCredentials = (
    crawl: { auth: AuthSetting | null; startUrl: string; listUrls?: Iterable<string>; userAgent: string },
    onReady: () => void,
    onFail: (message?: string) => void,
  ) => {
    credentialsRef.current = null;
    if (!crawl.auth) {
      onReady();
      return;
    }
    const check = new AbortController();
    checkRef.current = check;
    setTargetUrl(crawl.startUrl);
    setState('checking');
    setCheckDetails('');
    prepareCredentials({ ...crawl, signal: check.signal, onDescribe: setCheckDetails }).then(
      (credentials) => {
        checkRef.current = null;
        if (check.signal.aborted) {
          onFail();
          return;
        }
        credentialsRef.current = credentials;
        onReady();
      },
      (err: unknown) => {
        checkRef.current = null;
        onFail(check.signal.aborted ? undefined : err instanceof Error ? err.message : String(err));
      },
    );
  };

  /** Start a new crawl, with the credentials in the options if they are for this site. */
  const startNew = (startUrl: string, newList?: LoadedList) => {
    const refuse = (message?: string) => {
      setTargetList(undefined);
      setTargetUrl(undefined);
      setPromptMessage(message);
      setState('prompting');
    };
    let hasHosts: boolean;
    try {
      const spec = options.auth && 'file' in options.auth && newList ? readAuthFile(options.auth.file) : options.auth;
      hasHosts = spec !== null && 'hosts' in spec && (spec.hosts?.length ?? 0) > 0;
    } catch (err) {
      refuse(err instanceof Error ? err.message : String(err));
      return;
    }
    const boundTo = credentialSiteRef.current;
    const { auth, dropped } = authForCrawl({ auth: options.auth, boundTo, startUrl, isList: newList !== undefined, hasHosts });
    if (dropped) {
      setOptions(prev => ({ ...prev, auth: null }));
      credentialSiteRef.current = null;
      const message = `Credentials for ${boundTo} are not used for ${newList ? 'this list' : siteOf(startUrl)}`;
      setErrorMessage(message);
      setTimeout(() => setErrorMessage(''), 10_000);
      setConsoleMessages(prev => [...prev, { timestamp: Date.now(), level: 'warn', message } as ConsoleMessage].slice(-100));
    }
    setPromptMessage(undefined);
    withBrowser(options.renderJs, true, (rendering) =>
    withCredentials({ auth, startUrl, userAgent: options.userAgent, ...(newList ? { listUrls: newList.urls } : {}) }, () => {
      if (options.renderJs && !rendering) {
        renderingSkippedRef.current = true;
        setOptions(prev => ({ ...prev, renderJs: false }));
      }
      if (auth) credentialSiteRef.current = newList ? (boundTo ?? LIST_SITE) : siteOf(startUrl);
      setTargetList(newList);
      setTargetUrl(startUrl);
      setStats(prev => ({ ...prev, startTime: Date.now(), endTime: 0 }));
      setState('crawling');
    }, refuse), refuse);
  };

  // A crawl from the command line that has something to check first.
  useEffect(() => {
    if (initial.state !== 'checking' || !initial.targetUrl) return;
    let url = initial.targetUrl;
    try {
      url = normalizeUrl(url);
    } catch {
      // The command line has validated it.
    }
    if (!list) setPromptValue(url);
    startNew(url, list);
  }, []);

  /** Saving from Options. Only before a crawl do the saved settings become the ones the next crawl starts from. */
  const optionsSaving = (mode: OptionsMode): OptionsSaving => ({
    label: (current) => sourceLabel(baseSettings, current),
    saveDefaults: (current) => {
      saving(personalPath, () => savePersonalConfig(personalPath, current));
      setBaseSettings({ options: current, source: PERSONAL_SOURCE });
    },
    saveFile: (typed, current, replace) => {
      const path = resolveUserPath(typed);
      if (existsSync(path)) {
        if (statSync(path).isDirectory()) throw new Error(`${path} is a folder`);
        if (!replace) return 'exists';
      }
      saving(path, () => saveConfigFile(path, current));
      if (mode === 'edit') setBaseSettings({ options: current, source: basename(path) });
      return 'saved';
    },
  });

  /** Show a stored session read-only: no engine, no lock. */
  const openStored = (id: number) => {
    const session = store.sessions.get(id);
    if (!session) {
      setSessionsMessage(`Session ${id} not found.`);
      return;
    }
    setSessionId(session.id);
    setTargetUrl(session.startUrl);
    adoptSessionOptions(session);
    setStats(rebuildStats(store, session.id, countPending(store, session.id)));
    setPageCount(store.pages.count(session.id));
    setDataVersion(v => v + 1);
    setSessionsOpen(false);
    setPending(null);
    setState('finished');
  };

  /** Resume or restart from the sessions screen: the runtime-only Options step comes first. */
  const beginFromSessions = (kind: 'resume' | 'restart', id: number) => {
    const session = store.sessions.get(id);
    if (!session) return;
    adoptSessionOptions(session);
    setPending({ kind, id, from: 'sessions', note: maxPagesNote(store, id, kind) });
    setSessionsOpen(false);
    setState('preparing');
  };

  /** The runtime-only Options step closed: apply the edited values and start (or fall back to read-only). */
  const startPending = (edited: CrawlOptions) => {
    if (!pending) return;
    const { kind, id, from } = pending;
    const session = store.sessions.get(id);
    setPending(null);
    if (!session) {
      setSessionsMessage(`Session ${id} not found.`);
      setSessionsOpen(true);
      setState('prompting');
      return;
    }
    const overrides: RuntimeOverrides = runtimeOverrides(session.options, edited);
    if (from === 'launch' && settings.authOverride) overrides.auth = settings.authOverride;
    if (kind === 'resume' && store.pages.countFetched(id) >= (overrides.maxPages ?? session.options.maxPages)) {
      // Max Pages wasn't raised: nothing could be fetched, so just browse it.
      if (from === 'launch') {
        try {
          store.sessions.releaseLock(id);
        } catch {
          // Best effort: a stale lock is reconciled anyway.
        }
      }
      openStored(id);
      return;
    }
    const notStarted = (message: string | undefined) => {
      if (from === 'sessions') {
        setSessionsMessage(message ?? '');
        setSessionsOpen(true);
        setState('prompting');
      } else {
        openStored(id);
        if (message !== undefined) onCrawlError(new Error(message));
      }
    };
    const refused = (message?: string) => {
      // The command line took the lock before the Options step; no engine will release it.
      if (from === 'launch') store.sessions.releaseLock(id);
      notStarted(message);
    };
    withBrowser(session.options.renderJs, false, () => withCredentials({
      auth: overrides.auth ?? session.options.auth, startUrl: session.startUrl, userAgent: session.options.userAgent,
      ...(session.mode === 'list' ? { listUrls: store.lists.urls(id) } : {}),
    }, () => {
    try {
      const prepared = kind === 'resume' ? prepareResume(store, id, overrides) : prepareRestart(store, id, overrides, (warning) => console.warn(warning));
      setSessionId(prepared.id);
      setTargetUrl(prepared.startUrl);
      adoptSessionOptions(prepared);
      setStats(rebuildStats(store, prepared.id, countPending(store, prepared.id)));
      setPageCount(store.pages.count(prepared.id));
      setDataVersion(v => v + 1);
      setStartMode('resume');
      setState('crawling');
    } catch (err) {
      notStarted(err instanceof Error ? err.message : String(err));
    }
    }, refused), refused);
  };

  /** A list file entered at the prompt: load it and start a list crawl, or say why not. */
  const handleFileSubmit = async (path: string): Promise<string | null> => {
    let loaded: LoadedList;
    try {
      loaded = await loadUrlList(path, {
        readStdin: () => Promise.reject(new Error('stdin is not available here')),
        fetchSitemapUrls: (url) => fetchSitemapUrls(url, options.userAgent),
      });
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    if (loaded.urls.length === 0) return `No URLs in ${loaded.source}`;
    startNew(loaded.urls[0]!, loaded);
    return null;
  };

  const handleUrlSubmit = (url: string) => startNew(url);

  // After every hook: an early return above one would change the hook count when the width crosses MIN_WIDTH.
  if (termWidth < MIN_WIDTH && !isDialog(state)) {
    return (
      <Box padding={2}>
        <InkText color="yellow">
          Terminal too narrow ({termWidth} columns). Please resize to at least {MIN_WIDTH} columns.
        </InkText>
      </Box>
    );
  }

  if (state === 'browser') {
    if (browserQuestion) return <BrowserPrompt {...browserQuestion} install={browser.install} />;
    return (
      <Box width="100%" height="100%" alignItems="center" justifyContent="center">
        <InkText>Starting the browser…</InkText>
      </Box>
    );
  }

  if (state === 'checking') {
    return <Checking host={targetUrl ? siteOf(targetUrl) : ''} details={checkDetails} onCancel={() => checkRef.current?.abort()} />;
  }

  if (state === 'preparing' && pending) {
    const session = store.sessions.get(pending.id);
    return (
      <Options
        options={session?.options ?? options}
        onClose={startPending}
        isActive={true}
        mode="runtime-only"
        note={pending.note}
        saving={optionsSaving('runtime-only')}
      />
    );
  }

  if (state === 'prompting') {
    if (sessionsOpen) {
      return (
        <SessionsScreen
          store={store}
          onClose={() => { setSessionsOpen(false); setSessionsMessage(''); }}
          onView={openStored}
          onResume={(id) => beginFromSessions('resume', id)}
          onRestart={(id) => beginFromSessions('restart', id)}
          initialMessage={sessionsMessage}
        />
      );
    }
    if (promptOptionsOpen) {
      return (
        <Options
          options={options}
          onClose={(updated) => {
            setOptions(updated);
            setPromptOptionsOpen(false);
          }}
          isActive={promptOptionsOpen}
          saving={optionsSaving('edit')}
        />
      );
    }
    
    return (
      <Box width="100%" height="100%" alignItems="center" justifyContent="center">
        <Prompt
          onSubmit={handleUrlSubmit}
          onSubmitFile={handleFileSubmit}
          onOpenOptions={() => setPromptOptionsOpen(true)}
          onOpenSessions={() => setSessionsOpen(true)}
          onQuit={() => exit()}
          initialValue={promptValue}
          isActive={!promptOptionsOpen}
          onValueChange={setPromptValue}
          message={promptMessage}
        />
      </Box>
    );
  }

  if (optionsOpen) {
    return (
      <Options 
        options={options} 
        // Read-only: a session's options are fixed once it has started, and closing must not touch the crawl.
        onClose={() => setOptionsOpen(false)}
        isActive={optionsOpen}
        mode="read-only"
        saving={optionsSaving('read-only')}
      />
    );
  }

  if (detailPage && sessionId !== undefined) {
    return (
      <PageDetail
        key={detailPage.url}
        page={detailPage}
        onClose={() => setDetailPage(null)}
        isActive={!!detailPage}
        store={store}
        sessionId={sessionId}
        onOpen={setDetailPage}
        height={terminal.rows || 24}
      />
    );
  }

  const termHeight = terminal.rows || 24;
  const tableWidth = statsVisible ? Math.floor(termWidth * 0.7) : termWidth;

  return (
    <Box flexDirection="column" width="100%" height={termHeight}>
      <TabLine view={view} query={query} width={termWidth} issueTitle={issueTitle} />
      {searchOpen && (
        <SearchBox
          initialValue={query.search ?? ''}
          width={termWidth}
          onSubmit={(value) => {
            setQuery(q => withSearch(q, value));
            setSearchOpen(false);
          }}
          onCancel={() => {
            setQuery(q => withSearch(q, ''));
            setSearchOpen(false);
          }}
        />
      )}
      <Box flexDirection="row" flexGrow={1} overflowY="hidden">
        {/* The Pages table stays mounted under the Issues view, so switching views keeps its selection. */}
        <Box display={view === 'pages' ? 'flex' : 'none'}>
          <Table
            // A new query starts a new table: selection and scroll reset.
            key={JSON.stringify(query)}
            ref={tableRef}
            total={total}
            getRows={getRows}
            dataVersion={refreshVersion}
            isFocused={view === 'pages' && !optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            availableHeight={tableAvailableHeight}
            onSelect={openDetail}
            followAllowed={canFollow(query)}
            header={
              <Box justifyContent="center">
                <InkText bold underline={!textInputOpen && focusedPanel === 'table'}>
                  {hasFilters(query) ? `Crawled Pages · ${total} of ${pageCount} match` : 'Crawled Pages'}
                </InkText>
              </Box>
            }
          />
        </Box>
        {view === 'issues' && (
          <IssuesView
            rows={issuesList}
            isFocused={!optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            height={tableAvailableHeight}
            onDrill={drillIntoIssue}
          />
        )}
        {view === 'images' && (
          <ImagesView
            total={imageTotal}
            getRows={getImageRows}
            dataVersion={refreshVersion}
            isFocused={!optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            height={tableAvailableHeight}
            onDrill={drillIntoImage}
          />
        )}
        {view === 'custom' && (
          <CustomView
            columns={customCols}
            total={customTotal}
            overall={customOverall}
            filterLabel={customFilter ? `${customFilter.name} hits` : null}
            getRows={getCustomRows}
            dataVersion={refreshVersion}
            isFocused={!optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            height={tableAvailableHeight}
            onOpen={openPageByUrl}
          />
        )}
        {view === 'structure' && (
          <StructureView
            key={sessionId}
            read={readFolder}
            memory={structureMemory}
            isFocused={!optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            height={tableAvailableHeight}
            onDrill={drillIntoFolder}
            onOpen={openPageByUrl}
          />
        )}
        {view === 'compare' && (
          <CompareView
            header={baselineId !== null && compareSummary ? compareHeader(baselineId, compareSummary) : null}
            kind={compareKind}
            kindLabel={COMPARE_KINDS.find((k) => k.id === compareKind)!.label}
            total={compareTotal}
            getRows={getCompareRows}
            dataVersion={compareVersion}
            isFocused={!optionsOpen && !textInputOpen && focusedPanel === 'table'}
            width={tableWidth}
            height={tableAvailableHeight}
            onOpen={openPageByUrl}
          />
        )}
        {statsVisible && (
          <Sidebar ref={sidebarRef} stats={stats} isFocused={!textInputOpen && focusedPanel === 'sidebar'} availableHeight={tableAvailableHeight} />
        )}
      </Box>
      {menu === 'filter' && (
        <Box position="absolute" marginTop={TAB_LINE_HEIGHT + 1} marginLeft={2}>
          <ChoiceMenu<QuickFilter>
            title="Filter"
            options={QUICK_FILTERS}
            onChoose={(f) => {
              setQuery(q => applyQuickFilter(q, f));
              setMenu(null);
            }}
            onCancel={() => setMenu(null)}
          />
        </Box>
      )}
      {menu === 'custom-filter' && (
        <Box position="absolute" marginTop={TAB_LINE_HEIGHT + 1} marginLeft={2}>
          <ChoiceMenu<string>
            title="Show"
            options={[{ id: '', label: 'All pages' }, ...customCols.map((c) => ({ id: c.name, label: `${c.name} hits` }))]}
            onChoose={(name) => {
              setCustomFilter(customCols.find((c) => c.name === name) ?? null);
              setMenu(null);
            }}
            onCancel={() => setMenu(null)}
          />
        </Box>
      )}
      {menu === 'baseline' && (
        <Box position="absolute" marginTop={TAB_LINE_HEIGHT + 1} marginLeft={2}>
          {baselineMenu.length === 0 ? (
            <ChoiceMenu<string>
              title="Compare with: no other sessions in this database"
              options={[{ id: '', label: 'Close' }]}
              onChoose={() => setMenu(null)}
              onCancel={() => setMenu(null)}
            />
          ) : (
            <ChoiceMenu<string>
              title="Compare with"
              options={baselineMenu.map((o) => ({ id: String(o.id), label: o.label }))}
              onChoose={(id) => {
                setBaselineId(Number(id));
                setCompareKind('changes');
                setView('compare');
                setMenu(null);
              }}
              onCancel={() => setMenu(null)}
            />
          )}
        </Box>
      )}
      {menu === 'compare-kind' && (
        <Box position="absolute" marginTop={TAB_LINE_HEIGHT + 1} marginLeft={2}>
          <ChoiceMenu<CompareKind>
            title="Show"
            options={COMPARE_KINDS}
            onChoose={(k) => {
              setCompareKind(k);
              setMenu(null);
            }}
            onCancel={() => setMenu(null)}
          />
        </Box>
      )}
      {menu === 'export' && (
        <Box position="absolute" marginTop={TAB_LINE_HEIGHT + 1} marginLeft={2}>
          <ChoiceMenu<ExportChoice>
            title="Export"
            options={EXPORT_CHOICES}
            onChoose={(choice) => {
              setMenu(null);
              runMenuExport(choice);
            }}
            onCancel={() => setMenu(null)}
          />
        </Box>
      )}

       {consoleOpen && (
         <Box position="absolute" marginTop={(terminal.rows || 24) - CONSOLE_PANEL_HEIGHT - STATUS_BAR_HEIGHT} width="100%">
           <ConsolePanel messages={consoleMessages} visible={true} />
         </Box>
       )}
       <StatusBar
         exportMessage={exportMessage}
         errorMessage={errorMessage}
         messageCount={consoleMessages.length}
         consoleOpen={consoleOpen}
         hasErrorMessages={consoleMessages.some(message => message.level === 'error')}
         isPaused={isPaused}
         dbPath={store.path}
         sessionId={sessionId}
         crawling={state === 'crawling'}
         analysis={analysis}
       />
    </Box>
  );
};
