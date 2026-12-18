#!/usr/bin/env node
/**
 * Executable entry. React's development build records a `performance.measure()` entry (with a diff of the
 * changed props) for every component render, and Node keeps every entry for the life of the process: during
 * a long crawl the TUI re-renders several times a second and the heap grows until V8 runs out of memory.
 * React picks its build when it is first imported, and static imports are evaluated before this module's
 * code, so the mode is set here and the app is loaded afterwards. Run with NODE_ENV=development to debug React.
 */
process.env['NODE_ENV'] ??= 'production';

await import('./cli.js');
