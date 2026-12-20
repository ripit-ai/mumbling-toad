# Standalone download from GitHub Releases

**Status:** draft, awaiting approval

## Why

Running MumblingToad today takes a checkout, pnpm and Node 26. People should be able to download it from the repository's Releases page on Mac, Windows or Linux and run it with nothing else installed.

## Approaches

| | What people get | Trade-off |
| --- | --- | --- |
| **A. Folder with its own Node (chosen)** | An archive of 45–75 MB (measured on Linux x64) | A folder rather than one file. Runs the same code and Node version the tests use. |
| B. One file, Node's single executable | One program | Needs code to unpack the native HTTP client, dictionaries and axe-core at run time. Not tried. |
| C. One file, Bun | One program, 146 MB uncompressed | Failed at startup when tried (optional dependencies of Ink and Playwright). Would run on an engine the tests don't cover. |

A was tried on Linux x64 with no Node on the PATH: a crawl, the spelling check and a rendered crawl all worked.

## Downloads

| Platform | File |
| --- | --- |
| Mac, Apple silicon | `mumbling-toad-<version>-macos-arm64.tar.gz` |
| Mac, Intel | `mumbling-toad-<version>-macos-x64.tar.gz` |
| Windows, x64 | `mumbling-toad-<version>-windows-x64.zip` |
| Linux, x64 | `mumbling-toad-<version>-linux-x64.tar.gz` |
| Linux, ARM64 | `mumbling-toad-<version>-linux-arm64.tar.gz` |

`SHA256SUMS.txt` is published with them. Each archive holds one folder of the same name:

```
mumbling-toad        launcher (mumbling-toad.cmd on Windows)
node                 the official Node binary (node.exe on Windows), unmodified
app/                 dist, package.json and production dependencies, with no symlinks
LICENSE, THIRD-PARTY-LICENSES.txt
```

The launcher works from any folder and through a symlink, and passes on all arguments and the exit code. Node is downloaded from nodejs.org at a pinned version and checked against its published checksum.

Linux needs glibc, so Alpine isn't supported. Windows on ARM isn't built natively.

## Changes in the app

- **`--install-browser`** downloads the Chromium build that this version's Playwright needs, then exits. The "Chromium is not installed" message names this command in a download, and keeps the `pnpm` command in a checkout.
- **`--version`** prints the version. `APP_VERSION` comes from `package.json`, so the tag, the archive names and the app can't disagree.

There is no automatic update and no check for new versions.

## Building and releasing

- **On every pull request and push to `main`:** tests, type check and lint on Linux; tests on Mac and Windows. The suite has only run on Linux so far, so expect to fix some tests, and possibly some bugs, on the other two.
- **On a tag `v<version>`:** the workflow stops if the tag doesn't match `package.json`. Each platform is then built on a GitHub machine of its own kind, because the native parts are installed per platform.
- **Check before publishing:** each archive is unpacked into a folder with a space in its name and run with no other Node on the PATH. It must crawl a small local site, find a planted spelling mistake, and install Chromium and render a page.
- **Publish:** only when every platform passes. The release is created as a draft, with generated notes, for a person to publish.
- **Permissions:** only the publishing job can write to the repository. Third-party actions are pinned to a commit.

The first release is `1.1.0`; its release notes start the project's history.

## Security warnings

The downloads aren't signed. macOS may block the first launch, and Windows may show a SmartScreen warning. The README explains how to allow the app, and how to check the checksum. The exact macOS steps need confirming on a real Mac: a build machine doesn't download through a browser, so it won't show the warning.

Signing can be added later. It needs a paid Apple developer account and a Windows certificate.

## Not included

npm, Homebrew, winget, Docker, installers, single-file programs, code signing and automatic updates.

## Open question

**Licence:** `package.json` says ISC, but there is no `LICENSE` file. The licence and the name in its copyright line need confirming before the first release.
