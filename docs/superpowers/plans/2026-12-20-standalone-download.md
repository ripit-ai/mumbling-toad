# Standalone Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mac, Windows and Linux archives on GitHub Releases that run with nothing else installed, and an app that offers to download its browser when rendering needs it.

**Architecture:** A bundle script puts the built app, its production dependencies and the official Node binary in one folder with a launcher. GitHub Actions builds, checks and drafts the release, one machine per platform. In the app, a small `src/browser/` module probes for and installs Chromium's headless shell by running Playwright's own installer; the interface, `--headless` and `--install-browser` share it.

**Tech Stack:** TypeScript ESM, Ink, Playwright 1.63.0, pnpm 12, Node 26.15.0, vitest, GitHub Actions.

**Spec:** [2026-12-20-standalone-download-design.md](../specs/2026-12-20-standalone-download-design.md)

## Global Constraints

- Platforms: `macos-arm64`, `macos-x64`, `windows-x64`, `linux-x64`, `linux-arm64`. File names: `mumbling-toad-<version>-<platform>.tar.gz`, `.zip` on Windows.
- Bundled Node: exactly `26.15.0`, from nodejs.org, checked against its `SHASUMS256.txt`, unmodified.
- Licence: MIT. `LICENSE` reads `Copyright (c) 2026 The MumblingToad contributors`.
- First release: `1.1.0`.
- Browser install arguments: `install --only-shell --no-remove chromium`. Without `--no-remove`, Playwright deletes browsers it thinks no project uses.
- Nothing is downloaded without the person asking for it. `--headless` never asks and never downloads.
- No session is created, changed or cleared before the browser question is settled.
- Third-party actions are pinned to a commit: `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (v7.0.1), `pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115` (v6.1.1), `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` (v7.2.0), `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9` (v7.0.2), `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333` (v8.0.2).
- Workflows have `permissions: contents: read`; only the release's publishing job has `contents: write`.
- `.vscode/` is never staged.

## Review Focus

- The folder's path has spaces or non-ASCII characters, or the launcher is run through a symlink: the app starts and receives its arguments intact (Task 5).
- Esc or Ctrl+C during the browser download: the installer process ends, and the next attempt works (Tasks 2 and 4).
- The browser is installed but can't start (Linux system libraries, sandbox): the message names that problem and never offers a download that can't help (Tasks 2 and 4).
- Back on a resume or restart from the command line: the session's lock is released and its data is untouched (Task 4).
- A crawl given on the command line with rendering on and no credentials, which today skips straight to crawling: it still asks (Task 4).

---

### Task 1: Tests on all three systems

First, because what it turns up is the plan's biggest unknown.

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: whatever fails on Mac or Windows, with its test

**Interfaces:**
- Produces: workflow `CI`, called by Task 6 through `workflow_call`.

- [ ] **Step 1: Write the workflow.** Triggers: `pull_request`, `push` to `main`, `workflow_call`. Job `test` runs on `ubuntu-24.04`, `macos-15` and `windows-2025` with `fail-fast: false`: checkout, pnpm, Node 26.15.0 with the pnpm cache, `pnpm install --frozen-lockfile`, `pnpm exec playwright install --only-shell chromium` (`--with-deps` on Linux), `pnpm test`. Job `lint` on `ubuntu-24.04`: `pnpm exec tsc --noEmit` and `pnpm lint`.
- [ ] **Step 2: Commit, push the branch and open a draft pull request.** Run: `gh pr checks --watch`. Expected: `lint` and Linux pass; Mac and Windows may fail.
- [ ] **Step 3: Fix each failure at its cause.** A product bug gets a test that failed first. A test that assumes Linux is made portable. A test is skipped on a system only when what it tests doesn't exist there (such as file modes on Windows), with a comment saying so.
- [ ] **Step 4: Check.** Expected: every job passes, and the same number of tests runs on each system apart from those skips. Commit.

### Task 2: Find and install the browser

**Files:**
- Create: `src/browser/install.ts`, `src/browser/install.test.ts`
- Modify: `src/crawler/renderer.ts` (messages, classifying a failed launch)

**Interfaces:**
- Produces:

```ts
export type BrowserState = { kind: 'ready' } | { kind: 'missing' } | { kind: 'broken'; message: string };
/** Launches and closes the headless shell: the only check that also finds missing system libraries. */
export function probeBrowser(): Promise<BrowserState>;
export interface InstallProgress { percent: number; total: string }
/** Resolves once installed; rejects with the installer's reason, or an AbortError. */
export function installBrowser(opts: { signal?: AbortSignal; onProgress?: (p: InstallProgress) => void; command?: readonly string[] }): Promise<void>;
export function parseProgress(line: string): InstallProgress | null;
```

  From `renderer.ts`: `CHROMIUM_MISSING_MESSAGE = 'JavaScript rendering needs a browser that is not installed: run mumbling-toad --install-browser'` and a new `CHROMIUM_LIBRARIES_MESSAGE` that names `sudo npx playwright install-deps chromium` and the missing libraries Playwright lists.

- [ ] **Step 1: Write the failing tests.**

```ts
expect(parseProgress('|■■■■        |  40% of 114.3 MiB')).toEqual({ percent: 40, total: '114.3 MiB' });
expect(parseProgress('Downloading Chrome Headless Shell')).toBeNull();
```

  `probeBrowser`: `ready` with the installed browser; `missing` with `PLAYWRIGHT_BROWSERS_PATH` set to an empty folder; `broken` with the sandbox and libraries messages, given launch errors in Playwright's wording. `installBrowser`, with `command` pointing at a small Node script: reports progress in order; rejects with the last error line on exit 1; on abort the child has exited before the promise rejects.
- [ ] **Step 2: Run them.** Run: `node_modules/.bin/vitest run src/browser`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** The default command is `process.execPath` with `cli.js` beside the resolved `playwright/package.json`, then the arguments in Global Constraints. The progress text is ANSI-coloured and arrives in chunks: strip codes and split on `\r` and `\n`.
- [ ] **Step 4: Run them, and the renderer and engine render tests.** Expected: PASS. Commit.

### Task 3: Command line, version and licence

**Files:**
- Create: `LICENSE`
- Modify: `package.json`, `tsconfig.json`, `src/constants.ts`, `src/constants.test.ts`, `src/cli.tsx`, `src/build.test.ts`

**Interfaces:**
- Consumes: `probeBrowser`, `installBrowser`, `CHROMIUM_MISSING_MESSAGE` (Task 2).
- Produces: `--install-browser`, `--version`; `APP_VERSION: string` read from `package.json`.

- [ ] **Step 1: Write the failing tests** in `src/build.test.ts`, against the built program:
  - `--version` prints exactly the version in `package.json` and exits 0.
  - `--install-browser` with the browser present prints `The browser is already installed.` and exits 0.
  - `--install-browser` with a URL or session flag exits 1 and names the conflict.
  - `--headless` with `renderJs` on and `PLAYWRIGHT_BROWSERS_PATH` set to an empty folder exits 1, prints `--install-browser`, and leaves no session, for a new crawl. For `--restart`, the session's pages are still there.
- [ ] **Step 2: Run them.** Run: `node_modules/.bin/vitest run src/build.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Import `package.json` with `with { type: 'json' }`, so the bundle contains the version (`tsconfig.json` has `rootDir: src`, which rejects a file outside it: remove that line). Pass it to meow as `version`. `--install-browser` runs before the database is opened and prints one progress line per 10%. The headless check sits before `headlessCredentials`, uses the session's own options on a resume or restart, and is skipped for `--open`. In `package.json`: version `1.1.0`, licence `MIT`, `bin`, and `@types/react` moved to `devDependencies`.
- [ ] **Step 4: Run the whole suite, tsc and eslint.** Expected: PASS. Commit.

### Task 4: Ask in the interface

**Files:**
- Create: `src/components/browser-prompt.tsx`, `src/components/browser-prompt.test.ts`
- Modify: `src/app.tsx`, `src/app.input.test.ts`

**Interfaces:**
- Consumes: Task 2's functions, passed to `App` as an optional prop for tests: `browser?: { probe: typeof probeBrowser; install: typeof installBrowser }`.
- Produces: `AppState` gains `'browser'`.

```tsx
export const BrowserPrompt: React.FC<{
  /** False on a resume or restart: the session was rendered, so it can't go on without. */
  canSkip: boolean;
  install: typeof installBrowser;
  onInstalled: () => void;
  onSkip: () => void;
  onBack: () => void;
}>;
```

- [ ] **Step 1: Write the failing component tests.** The question reads as in the spec, without `[N]` when `canSkip` is false, and N then does nothing. Y shows `Downloading the browser… 40% of 114.3 MiB`. Esc while downloading aborts and returns to the question. A failure shows its reason with `[Y] Try again`.
- [ ] **Step 2: Write the failing app tests** with a fake `browser`:
  - Rendering on and browser missing: asks, and `store.sessions.list()` is empty. The same for a URL given on the command line without credentials.
  - N: the session is created with `renderJs: false`; back at the prompt, Options still shows rendering on.
  - Y: installs, then the session is created with `renderJs: true`.
  - Back on a new crawl returns to the prompt with the URL kept.
  - Back on `--restart`: the pages are still there and another process can take the lock.
  - `broken`: shows its message and doesn't offer a download.
  - Rendering off: `probe` is never called.
- [ ] **Step 3: Run both.** Run: `node_modules/.bin/vitest run src/components/browser-prompt.test.ts src/app.input.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `withBrowser(renderJs, canSkip, onReady, onBack)` in `app.tsx`, beside `withCredentials` and called before it in `startNew` and `startPending`. A command-line crawl with rendering on starts in `checking`, as one with credentials does. Skipping changes the options of that session only.
- [ ] **Step 5: Run the whole suite, tsc and eslint.** Expected: PASS. Commit.

### Task 5: Build and check an archive

**Files:**
- Create: `scripts/bundle.mjs`, `scripts/smoke.mjs`, `scripts/launcher.sh`, `scripts/launcher.cmd`, `src/launcher.test.ts`
- Modify: `package.json` (`"bundle"` script), `.gitignore` (`release/`), `eslint.config.ts` if it doesn't cover `scripts/`

**Interfaces:**
- Produces: `node scripts/bundle.mjs` writes `release/<archive>` for the machine it runs on and prints its path. `node scripts/smoke.mjs <archive>` exits 0 when it works.

- [ ] **Step 1: Write the failing launcher test.** In a folder named `a b é`, with a stub `app/dist/cli.js` that prints its arguments as JSON and exits 7: the launcher passes `['x y', '--flag', '']` intact and returns 7, directly and (not on Windows) through a relative symlink in another folder.
- [ ] **Step 2: Run it.** Run: `node_modules/.bin/vitest run src/launcher.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the launchers.** The shell one follows symlinks with a `readlink` loop and ends in `exec`. The Windows one ends in `"%~dp0node.exe" "%~dp0app\dist\cli.js" %*`. Run the test again. Expected: PASS.
- [ ] **Step 4: Write `bundle.mjs`.** Build with tsup. Copy `dist`, `package.json`, the lockfile and `pnpm-workspace.yaml` to `app/`, and install there with `--prod --frozen-lockfile --config.node-linker=hoisted`. Remove `.bin`. Fail if `app/` has a symlink or no `impit` binary. Download and check Node, copying its binary and licence. Write `THIRD-PARTY-LICENSES.txt` from each package's licence and notice files, naming any package that has none. Archive with `tar` (`tar -a` makes the zip on Windows).
- [ ] **Step 5: Write `smoke.mjs`.** Unpack into a temporary folder named `smoke test é`. Run the launcher with no other Node on the PATH and new home, data and browser folders. Check `--version`; a crawl of a local site whose `--export spelling` contains `recieve,receive`; `--install-browser`; then a crawl with `renderJs` on that finds a title set by script.
- [ ] **Step 6: Run both here.** Run: `pnpm bundle && node scripts/smoke.mjs release/mumbling-toad-1.1.0-linux-x64.tar.gz`. Expected: exit 0, archive under 80 MB. Commit.

### Task 6: Release workflow

**Files:**
- Create: `.github/workflows/release.yml`

**Interfaces:**
- Consumes: Task 1's workflow, Task 5's scripts.

- [ ] **Step 1: Write it.** Triggers: a tag `v*`, and `workflow_dispatch`, which builds and checks but doesn't publish. Jobs: `version` fails unless the tag is `v` plus the version in `package.json`; `ci` calls `ci.yml`; `build` runs the bundle and smoke scripts on `macos-15`, `macos-15-intel`, `windows-2025`, `ubuntu-22.04` and `ubuntu-22.04-arm` and uploads each archive; `publish`, on tags only and after all of them, writes `SHA256SUMS.txt` and runs `gh release create "$TAG" --draft --generate-notes --verify-tag`.
- [ ] **Step 2: Check it on the branch.** `workflow_dispatch` only works once the file is on `main`, so add a temporary `pull_request` trigger, push, and watch. Expected: five archives that pass their checks, and `publish` skipped. Remove the trigger and commit.

### Task 7: Documentation

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Write it.** Installation leads with downloading: which file for which computer, unpacking, running, putting it on the PATH, checking the checksum, and allowing the unsigned app on Mac and Windows. Running from source moves below it. Update JavaScript rendering, the command-line options, the CI example, the project structure, and Known limitations (the `bin` entry is no longer missing; Alpine isn't supported).
- [ ] **Step 2: Check** that every command in the new text runs as written on Linux, and that no text still tells people to use `pnpm exec playwright install chromium` outside running from source. Commit.

---

After the final review, the pull request leaves draft. Merging it, pushing the `v1.1.0` tag and publishing the draft release are left to a person, as is trying the Mac and Windows downloads through a browser to confirm the security-warning steps.
