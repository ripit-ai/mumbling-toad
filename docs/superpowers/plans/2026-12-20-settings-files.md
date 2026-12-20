# Personal Settings and Config Files Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remember a person's preferred crawl settings, and let the interface load and save config files.

**Architecture:** A new `src/config/` module owns the config format, the personal settings path, reading and writing. `cli.tsx` resolves the settings for the run once and passes them to `App`. `Options` gains two save actions, which `App` carries out through the module.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Ink, meow, vitest.

**Spec:** [docs/superpowers/specs/2026-12-19-settings-files-design.md](../specs/2026-12-19-settings-files-design.md)

## Global Constraints

- No new dependencies; validation stays hand-written.
- A config file replaces personal settings; the two are never merged. Headless runs never read personal settings.
- Both kinds of file are flat JSON objects of crawl options, written with 2-space indentation and a final newline.
- The personal file holds only settings that differ from `DEFAULT_CRAWL_OPTIONS`. A saved config file holds all of them.
- Nothing is written unless every setting passes the same checks as loading.
- Source labels, exactly: `built-in defaults`, `your defaults`, the config file's base name, `session <id>`. When the settings have been changed since, ` (edited)` follows.
- Tests never read or write the real settings folder: always pass a temporary path.
- Text from files is passed through `sanitizeForTerminal` before it is shown.
- Run vitest as `node_modules/.bin/vitest` (`npx` isn't on PATH). For the full suite, run three shards at once:
  `for i in 1 2 3; do node_modules/.bin/vitest run --shard=$i/3 --maxWorkers=8 & done; wait`
- No test may fail, and `tsc --noEmit` and `pnpm lint` stay clean.

## Review Focus

1. The personal file is a symlink, as dotfile managers make: saving updates the target and keeps the link. (Task 1)
2. A file saved by a Windows editor starts with a byte order mark: it loads. (Task 1)
3. A config file from someone else has control characters in a key: the error shows them cleaned. (Task 2)
4. The personal file is broken, and the person only wants `--open`, `--sessions` or a headless run: those still work. (Task 2)
5. A path typed as `~/client.json` in Options goes to the home folder, not a folder named `~`. (Task 3)

---

### Task 1: The config module

**Files:**
- Move: `src/headless/config.ts` → `src/config/parse.ts`, and `src/headless/config.test.ts` → `src/config/parse.test.ts` (`git mv`)
- Create: `src/config/paths.ts`, `src/config/files.ts`, with a test file for each
- Modify: `src/cli.tsx` (import and call), `src/crawler/viewports.ts` (export `MIN_SIDE`, `MAX_SIDE`)

**Interfaces:**
- Produces:
  ```ts
  // parse.ts: `source` starts every error message
  export function parseConfig(json: string, source: string): Partial<CrawlOptions>;
  // paths.ts
  export function personalConfigPath(opts?: DefaultDbPathOptions): string;
  // files.ts: all three throw UsageError
  export function readConfigFile(path: string): Partial<CrawlOptions>;
  export function saveConfigFile(path: string, options: CrawlOptions): void;
  export function savePersonalConfig(path: string, options: CrawlOptions): void;
  ```

- [ ] **Step 1: Write the failing tests**
  - `parse.test.ts`: pass a source to every call. Add: `parseConfig('{"maxPages": 0}', 'client.json')` throws `client.json: "maxPages" must be at least 1`; a leading `\ufeff` is accepted; a 4001 px wide viewport is refused and 4000 is accepted.
  - `paths.test.ts`, passing `env`, `platform` and `home`:
    - Linux: `/cfg/mumbling-toad/config.json` with `XDG_CONFIG_HOME=/cfg`, else `/home/u/.config/mumbling-toad/config.json`
    - macOS: `/Users/u/Library/Application Support/mumbling-toad/config.json`
    - Windows: `%APPDATA%\mumbling-toad\config.json`, else `<home>\AppData\Roaming\mumbling-toad\config.json`
  - `files.test.ts`, in a `tmpDir()`:
    - `saveConfigFile` then `readConfigFile` returns every option, equal to what was saved.
    - `savePersonalConfig` with only `maxPages: 50` changed writes exactly `{ "maxPages": 50 }`; with nothing changed it writes `{}`. It creates missing folders.
    - Saving `maxConcurrency: 0` with either function throws `/"maxConcurrency" must be between 1 and 50/`, and an existing file keeps its bytes.
    - Saving through a symlink updates the target; the link is still a symlink.
    - After a save, the folder contains only the saved file (no temporary file left).
    - Reading a missing file throws `<path>: file not found`; reading a folder throws a `UsageError` that names the path.
    - `saveConfigFile` into a missing folder throws a `UsageError` that names the folder and creates nothing.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/config`. Expected: FAIL, modules or behaviour missing.

- [ ] **Step 3: Implement.** Validate on save by passing the JSON about to be written to `parseConfig`. Compare with the defaults using `isDeepStrictEqual` from `node:util`. Write a temporary file beside the real target (`realpathSync` when the target exists), then `renameSync`; remove the temporary file if that fails. `cli.tsx` passes the path given to `--config` as the source.

- [ ] **Step 4: Run** `node_modules/.bin/vitest run src/config src/headless` and `node_modules/.bin/tsc --noEmit`. Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat: add a config module that reads and writes settings files`

### Task 2: Use the right settings for each run

**Files:**
- Create: `src/config/settings.ts`, `src/config/settings.test.ts`
- Modify: `src/headless/flags.ts` (drop `--config` from `HEADLESS_ONLY` and `HeadlessFlags`), `src/headless/flags.test.ts`, `src/cli.tsx`, `src/app.tsx`
- Test: `src/app.input.test.ts`, `src/build.test.ts`

**Interfaces:**
- Consumes: `readConfigFile`, `personalConfigPath` from Task 1.
- Produces:
  ```ts
  export interface Settings {
      /** The complete settings for a new crawl. */
      options: CrawlOptions;
      /** Only what the config file set: resume and restart apply a subset of these. */
      fromFile: Partial<CrawlOptions>;
      /** Where `options` came from, as shown in Options. */
      source: string;
  }
  export function resolveSettings(input: {
      configPath: string | undefined;
      headless: boolean;
      launch: LaunchPlan['kind'];
      personalPath: string;
  }): Settings;
  ```
  `App` gains the optional props `settings?: Settings` (default: built-in defaults) and `personalPath?: string` (default: `personalConfigPath()`).

- [ ] **Step 1: Write the failing tests**
  - `settings.test.ts`, with a personal file `{"maxPages": 50}` and a config file `{"maxDepth": 2}`:

    | headless | launch | config | `maxPages` | `maxDepth` | `source` |
    | --- | --- | --- | --- | --- | --- |
    | no | `new` | no | 50 | 10 | `your defaults` |
    | no | `new` | yes | 10000 | 2 | `client.json` |
    | yes | `new` | no | 10000 | 10 | `built-in defaults` |
    | yes | `new` | yes | 10000 | 2 | `client.json` |

    Also:
    - no personal file gives `built-in defaults`
    - a personal file containing `{"maxPages": 0}` throws a `UsageError` naming its path for the first row, and has no effect on rows 2 to 4 or on launches `open`, `resume`, `restart`, `list` and `delete`
    - without headless, a config file with `resume`, `restart` or `open` throws `--config with --resume, --restart or --open needs --headless`; with `list` or `delete` it throws `--config applies only to a crawl`
  - `flags.test.ts`: remove the `--config needs --headless` row.
  - `app.input.test.ts`: `App` launched with `{ kind: 'new' }` and settings whose `maxPages` is 1234 shows `1234` in Options (Ctrl+O, `\x0f`). Launched with a URL, the session it creates stores `maxPages: 1234`.
  - `build.test.ts`: `--config <file> --headless https://e.com` with the key `"a\u001b]0;x\u0007"` exits 1, names the file, and writes no ESC or BEL to stderr. Set `XDG_CONFIG_HOME`, `APPDATA` and `HOME` to a temporary folder for every CLI run in this file.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/config src/headless/flags.test.ts src/app.input.test.ts src/build.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** In `cli.tsx`, `newOptions` becomes `settings.options` plus `--max-pages`, and resume and restart overrides read `settings.fromFile`. The sitemap list fetch keeps using `newOptions.userAgent`. Sanitize settings errors before `fail`. In `app.tsx`, `initialFromLaunch` uses `settings.options` for new crawls. In `--help`, move `--config` from the headless group to the main options: `Crawl settings from a file (see Options, s to save one)`.

- [ ] **Step 4: Run** the same command and `node_modules/.bin/tsc --noEmit`. Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat: load personal settings and --config in the interface`

### Task 3: Save settings from Options

**Files:**
- Modify: `src/components/options.tsx`, `src/components/options-mode.ts`, `src/config/settings.ts`, `src/config/files.ts`, `src/app.tsx`, `README.md`, `docs/screaming-frog-feature-roadmap.md`
- Test: `src/app.input.test.ts`, `src/config/settings.test.ts`, `src/config/files.test.ts`

**Interfaces:**
- Consumes: `saveConfigFile`, `savePersonalConfig` (Task 1); `Settings` (Task 2).
- Produces:
  ```ts
  // settings.ts
  export function sourceLabel(settings: Pick<Settings, 'options' | 'source'>, current: CrawlOptions): string;
  // files.ts: expands a leading ~/ and resolves against the current folder
  export function resolveUserPath(input: string, home?: string, cwd?: string): string;
  // options.tsx: new optional prop; both actions throw an Error whose message is shown
  export interface OptionsSaving {
      label: (current: CrawlOptions) => string;
      saveDefaults: (options: CrawlOptions) => void;
      /** 'exists': nothing written; ask, then call again with replace true. */
      saveFile: (path: string, options: CrawlOptions, replace: boolean) => 'saved' | 'exists';
  }
  ```

- [ ] **Step 1: Write the failing tests**
  - `settings.test.ts`: `sourceLabel` gives `your defaults` for unchanged settings, `your defaults (edited)` after a change, and `your defaults` again once the change is undone.
  - `files.test.ts`: `resolveUserPath('~/a.json', '/home/u', '/w')` is `/home/u/a.json`; `'a.json'` is `/w/a.json`; `'/x/a.json'` is unchanged.
  - `app.input.test.ts`, with a temporary `personalPath`, keys sent one at a time:
    - The title row shows `Settings: built-in defaults`. After → on Auto throttle it shows `Settings: built-in defaults (edited)`.
    - `d` writes `{"autoThrottle": false}` to the personal path, and shows `Saved as your defaults` and `Settings: your defaults`.
    - Closing Options after a change writes no file.
    - `s`, a path, Enter writes all settings and shows `Saved to <path>`. Escape at the path writes nothing and stays in Options.
    - `s` to an existing file shows `Replace <name>? y/N`. `n` leaves its bytes unchanged; `y` replaces it.
    - With Concurrency edited to 0, `d` shows `"maxConcurrency" must be between 1 and 50` and writes nothing.
    - While a field is being edited, `d` and `s` are typed into it.
    - Options of an open session (`o`) shows `Settings: session <id>`; `d` does nothing there, and `s` saves that session's settings.
    - Back at the prompt after viewing session 1, Options shows `Settings: session 1`.

- [ ] **Step 2: Run** `node_modules/.bin/vitest run src/config src/app.input.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - `App` keeps the settings' `options` and `source` in state. It replaces them after a save in `edit` mode, and with the session's options and `session <id>` wherever it calls `setOptions(session.options)` or `setOptions(prepared.options)`. Saving in other modes leaves the label alone.
  - The label goes on the title row (`Crawl Options · Settings: …`). The path prompt, the question and save messages take the place of the footer text. Neither may add a row: Options still has to fit a 20-row terminal. Save messages stay until the next key.
  - The footer adds `s: save to file` in every mode, and `d: save as my defaults` in `edit` mode.

- [ ] **Step 4: Update the docs.**
  - README: a **Settings files** section (the table from the spec, where the personal file is on each platform, how to save, reset by deleting the file, and that a broken file stops the app); the `--config` entries; the Options keys `d` and `s`; the 4000 px window limit.
  - Roadmap: mark F33 in the table and its heading `part 1 done: personal settings and config files; issue settings and export settings left`. Replace the stale **How it fits** text with what was built.

- [ ] **Step 5: Run everything** at once: the three shards, `node_modules/.bin/tsc --noEmit` and `pnpm lint`. Expected: every test passes, with no type or lint errors.

- [ ] **Step 6: Try it** with a temporary `XDG_CONFIG_HOME` and database: save a config file from Options in a real terminal session, then run headless with `--config` on it against a local fixture site. The new session's stored options equal the saved file.

- [ ] **Step 7: Commit** `feat: save settings from Options`
