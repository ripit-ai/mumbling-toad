import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Box, useApp, useInput, useStdout, Text as InkText } from 'ink';
import { Prompt } from './components/prompt.js';
import { Sidebar, type SidebarHandle } from './components/sidebar.js';
import { StatusBar, getHintsText } from './components/status-bar.js';
import { Table, type TableHandle } from './components/table.js';
import { Options } from './components/options.js';
import { PageDetail } from './components/page-detail.js';
import { ConsolePanel } from './components/console-panel.js';
import { CrawlEngine } from './crawler/engine.js';
import type { CrawlStats, PageData, CrawlOptions, OnStatsUpdate, OnCrawlComplete, OnCrawlError } from './crawler/types.js';
import { APP_VERSION, DEFAULT_CRAWL_OPTIONS } from './constants.js';
import type { Store } from './storage/store.js';
import { normalizeUrl } from './utils.js';
import { exportResults } from './export/index.js';
import { ConsoleMessage, startCapture, stopCapture } from './console-capture.js';
import { useMouse } from './hooks/use-mouse.js';
import { type MouseEvent } from './mouse-parser.js';
import { type DebugLevel, initDebugLog, closeDebugLog, writeDebugLog } from './debug-logger.js';

/** crawlee version recorded on new sessions. */
const CRAWLEE_VERSION = '4.0.0';

interface AppProps {
  /** The open crawl database. Each crawl started from the app is a new session in it. */
  store: Store;
  initialUrl?: string;
  debugLevel?: DebugLevel;
}

type AppState = 'idle' | 'prompting' | 'crawling' | 'finished';

const INITIAL_STATS: CrawlStats = {
  pagesCrawled: 0,
  pagesInQueue: 0,
  errors: 0,
  blockedByRobots: 0,
  startTime: 0,
  uniqueUrlsFound: 0,
  indexableCount: 0,
  nonIndexableCount: 0,
  statusCodes: {},
  contentTypes: {},
  totalResponseTimeMs: 0,
  pausedDurationMs: 0,
};

export const App: React.FC<AppProps> = ({ store, initialUrl, debugLevel }) => {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [state, setState] = useState<AppState>(initialUrl ? 'crawling' : 'prompting');
  const [stats, setStats] = useState<CrawlStats>(INITIAL_STATS);
  const [sessionId, setSessionId] = useState<number | undefined>(undefined);
  // Row count and a version bumped on every write: the table reads its window from the store.
  const [pageCount, setPageCount] = useState(0);
  const [dataVersion, setDataVersion] = useState(0);
  const [options, setOptions] = useState<CrawlOptions>(DEFAULT_CRAWL_OPTIONS);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [promptValue, setPromptValue] = useState('');
  const [promptOptionsOpen, setPromptOptionsOpen] = useState(false);
  const [targetUrl, setTargetUrl] = useState<string | undefined>(initialUrl);
   const [exportMessage, setExportMessage] = useState<string>('');
   const [errorMessage, setErrorMessage] = useState<string>('');
   const [consoleMessages, setConsoleMessages] = useState<ConsoleMessage[]>([]);
   const [consoleOpen, setConsoleOpen] = useState(false);
   const [isPaused, setIsPaused] = useState(false);
   const [focusedPanel, setFocusedPanel] = useState<'table' | 'sidebar'>('table');
   const [statsVisible, setStatsVisible] = useState(true);
   const [detailPage, setDetailPage] = useState<PageData | null>(null);
  
   const engineRef = useRef<CrawlEngine | null>(null);
   const tableRef = useRef<TableHandle | null>(null);
   const sidebarRef = useRef<SidebarHandle | null>(null);

  const termWidth = stdout?.columns || 120;
  const MIN_WIDTH = 100;

  const CONSOLE_PANEL_HEIGHT = 11;
  const STATUS_BAR_HEIGHT = 2;
  const tableAvailableHeight = (stdout?.rows || 24) - STATUS_BAR_HEIGHT;

  if (termWidth < MIN_WIDTH && state !== 'prompting') {
    return (
      <Box padding={2}>
        <InkText color="yellow">
          Terminal too narrow ({termWidth} columns). Please resize to at least {MIN_WIDTH} columns.
        </InkText>
      </Box>
    );
  }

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
    if (state === 'crawling' && targetUrl && !engineRef.current) {
      // A session is created when a crawl starts (not when the app opens).
      let startUrl: string;
      try {
        startUrl = normalizeUrl(targetUrl);
      } catch {
        onCrawlError(new Error(`Invalid URL: ${targetUrl}`));
        return;
      }
      const session = store.sessions.create({
        startUrl,
        options,
        appVersion: APP_VERSION,
        crawleeVersion: CRAWLEE_VERSION,
      });
      setSessionId(session.id);
      setPageCount(0);
      engineRef.current = new CrawlEngine(
        store,
        session.id,
        {
          onPagesWritten,
          onStatsUpdate,
          onCrawlComplete,
          onCrawlError,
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
        }
      );

      engineRef.current.start('new').catch((err: unknown) => {
        onCrawlError(err instanceof Error ? err : new Error(String(err)));
      });
    }

    // Cleanup on unmount
    return () => {
      if (engineRef.current) {
        engineRef.current.abort();
        engineRef.current = null;
      }
    };
    // Not keyed on `options`: closing Options mid-crawl must not abort and restart the crawl.
  }, [state, targetUrl]);

  // Initialize start time if we start immediately
  useEffect(() => {
    if (initialUrl) {
      setStats(prev => ({ ...prev, startTime: Date.now() }));
    }
  }, [initialUrl]);

  const handleShutdown = () => {
    if (engineRef.current) {
      engineRef.current.abort();
      engineRef.current = null;
    }
    try {
      store.close();
    } catch {
      // Exiting anyway; the abort above already flushed and saved the session.
    }
    
    exit();
    process.stdout.write('\x1b[?1003l\x1b[?1006l');
    process.stdout.write('\x1B[2J\x1B[3J\x1B[H');
    process.exit(0);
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

  const mouseActive = state !== 'prompting' && !optionsOpen && !promptOptionsOpen;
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
        handleShutdown();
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
     if (input === 'o' && !optionsOpen) {
       setOptionsOpen(true);
     }
     if (input === 'c') {
       setConsoleOpen(prev => !prev);
     }
     if (input === 'p' && engineRef.current) {
       engineRef.current.togglePause();
       setIsPaused(engineRef.current.isPaused);
     }
   }, { isActive: state !== 'prompting' && !optionsOpen && !detailPage });

  const runExport = () => {
    if (sessionId === undefined) return;
    try {
      const { csvPath } = exportResults(store, sessionId, targetUrl || 'crawl');
      const csvName = csvPath.split('/').pop();
      setExportMessage(`Exported to ${csvName}`);
      setTimeout(() => setExportMessage(''), 3000);
    } catch (err) {
      onCrawlError(err instanceof Error ? err : new Error(String(err)));
    }
  };

  const getRows = useCallback(
    (offset: number, limit: number): PageData[] =>
      sessionId === undefined ? [] : store.pages.window(sessionId, offset, limit),
    [store, sessionId],
  );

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
      const delta = event.button === 64 ? -1 : 1;
      if (statsVisible && focusedPanel === 'sidebar' && sidebarRef.current) {
        sidebarRef.current.adjustScroll(delta);
      } else if (tableRef.current) {
        tableRef.current.adjustScroll(delta);
      }
      return;
    }

    if (state !== 'crawling') return;

    if (event.type === 'press') {
      const statusBarY = (stdout?.rows || 24) - 2;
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
          engineRef.current.togglePause();
          setIsPaused(engineRef.current.isPaused);
        } else if (hitLabel('s Stats')) {
          toggleStats();
        } else if (hitLabel('c Console')) {
          setConsoleOpen(prev => !prev);
        } else if (hitLabel('o Options')) {
          setOptionsOpen(true);
        } else if (hitLabel('e Export') && pageCount > 0) {
          runExport();
        } else if (hitLabel('q Quit')) {
          handleShutdown();
        }
      }
    }
  };

  useMouse({
    isActive: mouseActive,
    onMouseEvent: handleMouse,
  });

  const handleUrlSubmit = (url: string) => {
    setTargetUrl(url);
    setStats(prev => ({ ...prev, startTime: Date.now() }));
    setState('crawling');
  };

  if (state === 'prompting') {
    if (promptOptionsOpen) {
      return (
        <Options
          options={options}
          onClose={(updated) => {
            setOptions(updated);
            setPromptOptionsOpen(false);
          }}
          isActive={promptOptionsOpen}
        />
      );
    }
    
    return (
      <Box width="100%" height="100%" alignItems="center" justifyContent="center">
        <Prompt
          onSubmit={handleUrlSubmit}
          onOpenOptions={() => setPromptOptionsOpen(true)}
          onQuit={() => exit()}
          initialValue={promptValue}
          isActive={!promptOptionsOpen}
          onValueChange={setPromptValue}
        />
      </Box>
    );
  }

  if (optionsOpen) {
    return (
      <Options 
        options={options} 
        onClose={(updated) => { setOptions(updated); setOptionsOpen(false); }}
        isActive={optionsOpen}
      />
    );
  }

  if (detailPage) {
    return (
      <PageDetail
        page={detailPage}
        onClose={() => setDetailPage(null)}
        isActive={!!detailPage}
      />
    );
  }

  const termHeight = stdout?.rows || 24;

  return (
    <Box flexDirection="column" width="100%" height={termHeight}>
      <Box flexDirection="row" flexGrow={1} overflowY="hidden">
        <Table ref={tableRef} total={pageCount} getRows={getRows} dataVersion={dataVersion} isFocused={!optionsOpen && focusedPanel === 'table'} width={statsVisible ? Math.floor(termWidth * 0.7) : termWidth} availableHeight={tableAvailableHeight} onSelect={openDetail} />
        {statsVisible && (
          <Sidebar ref={sidebarRef} stats={stats} isFocused={focusedPanel === 'sidebar'} availableHeight={tableAvailableHeight} />
        )}
      </Box>

       {consoleOpen && (
         <Box position="absolute" marginTop={(stdout?.rows || 24) - CONSOLE_PANEL_HEIGHT - STATUS_BAR_HEIGHT} width="100%">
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
       />
    </Box>
  );
};
