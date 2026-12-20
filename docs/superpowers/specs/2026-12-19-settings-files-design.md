# Personal settings and config files (design)

Roadmap item F33, part 1 of 3. Parts 2 (issue types, priorities and thresholds) and 3 (export folder and
filename pattern) get their own designs and will use the same files.

## Intent

- Remember the crawl settings a person prefers, so they aren't entered again each time the app starts.
- Load settings from a chosen file, so a crawl can be repeated with the same settings anywhere.

## Today

- `--config <file.json>` sets crawl options, but only in headless mode.
- The interface starts from the built-in defaults. Changes made in Options are lost when the app closes.
- Options accepts numbers that the config check refuses: concurrency 0, for example. Saving them unchecked would
  produce a file that fails the next time it is loaded.

## Which settings a new crawl uses

| Run | Settings |
| --- | --- |
| Interface | built-in defaults + personal settings |
| Interface with `--config` | built-in defaults + the file |
| Headless | built-in defaults |
| Headless with `--config` | built-in defaults + the file |

Personal settings never mix with a config file, and never affect a headless run. Changes made in Options apply on
top, as today.

## Goals

### Personal settings
- Stored as `config.json` in the platform's settings folder: `$XDG_CONFIG_HOME/mumbling-toad` or
  `~/.config/mumbling-toad` on Linux, `~/Library/Application Support/mumbling-toad` on macOS,
  `%APPDATA%\mumbling-toad` on Windows.
- Read when the interface starts with a new crawl (prompt, URL or `--list`).
- Saved only by **Save as my defaults** (`d`) in Options before a crawl. Closing Options never writes the file.
- Holds only the settings that differ from the built-in defaults, so later improvements to the others still apply.
- Deleting the file goes back to the built-in defaults.

### Config files
- `--config <file.json>` also works in the interface, for a new crawl. With `--resume`, `--restart` or `--open` it
  still needs `--headless`, because a stored session keeps its own settings.
- **Save to file** (`s`) in Options asks for a path, relative to the current folder, and asks before replacing a
  file. It works in every Options mode, so the settings of a stored session can be saved and reused.
- Holds every setting, so the file means the same even if a built-in default changes later.

### Both
- Same format and same checks as `--config` today: one flat JSON object of crawl options.
- Settings are checked before saving. A bad value is named in Options and nothing is written.
- Files are written to a temporary file and renamed, so an interrupted save can't leave half a file.
- A file that can't be read, isn't valid JSON, or has an unknown key or bad value stops the app before anything is
  crawled, with a message naming the file and the problem. Crawling on with other settings could ignore a limit the
  person set, such as respecting robots.txt.
- Options shows where the settings came from: `Settings: your defaults`, `Settings: client.json` or
  `Settings: built-in defaults`.

## Non-goals

- Loading a config from the current folder automatically.
- Named profiles: use several files.
- Changing which settings a stored session can alter.
- Issue, threshold and export settings (parts 2 and 3).
- A reset action in Options.

## Approaches

1. **A config file replaces personal settings (chosen).** The same file gives the same settings on any machine.
2. A config file is layered over personal settings. Files can be shorter, but whatever they omit differs from
   person to person, which defeats repeatable runs.

Validation stays hand-written. The roadmap suggested zod, but the existing checks already cover every option with
clear messages.

## How it works

- The parser moves from `src/headless/config.ts` to a shared `src/config/` module, since both modes use it. Error
  messages name the file instead of always saying `--config`.
- The same module finds the personal settings path, reads it and writes both kinds of file.
- `cli.tsx` works out the settings once and passes them to the app, which uses them in place of the built-in
  defaults. Reading a `--list` sitemap uses their User-Agent too.
- The window size limit becomes 200 to 4000 px in both places. Options already enforces this, but config files
  accept up to 10,000.

## Left as it is

After a stored session is viewed or resumed, the next crawl from the prompt starts with that session's settings.
This is today's behaviour. Options shows `Settings: session 12` in that case, so it is visible.

## Testing

- Tests use a temporary settings folder, never the real one.
- Cover each row of the settings table; saving and reloading both kinds of file; refusing bad values on save and
  load; replacing a file only after confirmation; and the settings path on each platform.
