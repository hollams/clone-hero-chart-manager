# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Yarg Chart Manager**: a fork of Clone Hero Chart Manager 1.7.1 (`upstream` = `xlzipx/clone-hero-chart-manager`) with YARG features added. It is an Electron 33 + React 18 + TypeScript desktop app that searches RhythmVerse and Chorus Encore, installs charts into a Songs folder and manages that folder.

- `yarg-song-database` is the working and default branch. `main` is kept as a clean copy of upstream, so don't commit to it.
- `YARG-CHANGES.md` describes every feature added on top of upstream. Update it when a YARG feature changes.
- Upstream code is commented in Czech; YARG additions are commented in English and usually marked "(YARG additions)" in the file header. Keep YARG work in its own files where possible so upstream changes stay easy to merge.

## Commands

Run everything from `app/`:

```powershell
npm install
npm run dev          # electron-vite with hot reload
npm run typecheck    # both projects; or typecheck:node (main) / typecheck:web (renderer)
npm test             # regression tests; npm test -- safety runs only files with that name
npm run build        # bundles into app/out
npm run dist:yarg    # installer + portable .exe in app/dist (BUILD-APP.cmd does the same)
```

- Use `dist:yarg`, not `dist`/`dist:portable`. Those are upstream's builds: original name and app ID, auto-update from upstream, and a catalog seed that takes minutes to crawl.
- Tests are `app/test/*.test.ts`. `test/run.cjs` bundles them with esbuild and runs them on Electron's Node with a stand-in for `electron`; use only temporary folders, never the user's data. There is no linter. `scripts/e2e-test.mjs` is an upstream network test that looks for 7-Zip in a folder this repo doesn't have.
- If install fails on a very new Node version, run `app/fix-install.cmd`.

### Running and testing safely

- better-sqlite3 is built for Electron's ABI, so plain `node` can't load it. Run scripts that touch a database with the Electron binary and `ELECTRON_RUN_AS_NODE=1`.
- User data is in `%APPDATA%\chm` (from the package name `chm`), shared by dev and installed builds. The app is single-instance per data folder, so `npm run dev` quits at once if the installed app is open.
- To test without touching the user's real data, start the app with `--user-data-dir=<folder>` holding a copy of it. Add `--remote-debugging-port=<port>` to drive the UI. The copied config still points at the real Songs folder, so saving, moving or deleting songs there is real.

## Architecture

### Process boundary

Adding a call from the UI to the main process touches four places:

1. `src/shared/types.ts`: the `RendererApi` interface and the data types
2. `src/preload/index.ts`: the `window.api` bridge
3. `src/main/ipc.ts` (upstream features) or `src/main/songdbIpc.ts` (YARG features): the handler
4. the renderer component or `store.ts` that calls it

`src/shared/` is used by both sides. Show errors to the user through `userMsg()` from `shared/errors.ts`, which strips Electron's IPC wrapper.

### Two databases

- **`catalog.db`** (`core/catalog.ts`): metadata for all charts online, filled by `catalogsync.ts` (newest first, then deltas). UI queries go through a worker thread (`catalogreader.ts` → `catalogworker.ts`) because better-sqlite3 is synchronous and would freeze the window. It can be rebuilt; changing the stored format means bumping `DATA_VERSION` in `catalogsync.ts`.
- **`library.db`** (`core/songdb.ts`, YARG): the index of the user's own songs, plus tables added by `videolib.ts` and `albums.ts`. Bumping `SCHEMA_VERSION` drops and rescans **only** `songs`. The other tables (sync marks, video matches, album picks, wishlist) hold user choices that can't be rebuilt, so migrate those with `ALTER TABLE`. YARG settings also live here (`getSetting`/`setSetting`); upstream settings are in `config.json` (`core/config.ts`).

### Main process flows

- **Downloads**: `jobs.ts` runs the queue: `download.ts` → `extractor.ts` (7-Zip) or `sngextract.ts` → `converter.ts` (Onyx, for Rock Band CON files) → `library.ts` (install). Finished songs are then added to the song database by `songdbIpc.ts`.
- **Library paths**: the UI uses paths relative to the Songs folder; extra folders are prefixed `::<id>`. Always convert through `core/roots.ts`, which also blocks paths outside the library. The song database and its IPC use absolute paths (`abs`) instead.
- **Media**: audio and video are streamed over the custom `chm-audio://` and `chm-video://` protocols (`localaudio.ts`, `localvideo.ts`), with an allow-list of files.
- **Video sync**: `delaysync.ts` writes `video_start_time` to `song.ini` and moves videos; `autosync.ts` detects the delay, with the maths in `autosyncCore.ts` run in a worker; `batchsync.ts` does many songs, with undo. Delay = video time − audio time, so raising it moves the video ahead of the song.
- **Albums and wishlist**: `albums.ts` holds the data and `albummatch.ts` the pure matching logic. `musicbrainz.ts` must keep to one request a second.
- **OS differences** belong in `core/platform.ts`.

New worker threads need their own entry in `electron.vite.config.ts`.

### Renderer

- `store.ts` is one zustand store for search, downloads, player and settings. The YARG tools mostly keep their own component state and call `window.api` directly.
- `LibraryView.tsx` hosts the Tools menu and opens each tool (song database, video library, albums, wishlist and so on) in place of the folder list. It also owns Esc and back handling; an open tool counts as `anyDialog`, so a tool's own Esc behaviour must be checked before that.

### Domain facts that are easy to get wrong

- YARG identifies songs by uppercase **SHA1** of the chart file, Clone Hero by uppercase **MD5**. YARG playlists are `.json`; Clone Hero setlists are a binary `.setlist` format documented at the top of `core/playlists.ts`.
- Which instruments a song has is read from the notes (`chartlevels.ts`), not `song.ini`, whose difficulty values are often wrong.
- Read and write `song.ini` through `core/inifile.ts` (encodings, one-step replace). Some readers still do their own parsing.
- When replacing a video, the old one is kept as `video.previous.<ext>`; those files don't count as the song's video.

## Not in git

- `native/7zip` and `native/onyx` hold the bundled tools. `build/electron-builder.yarg.cjs` silently leaves out whichever is missing, so check they exist before a release build.
- `ffmpeg.exe` in the repo root is untracked but not ignored. Don't commit it.

## Other parts

- `worker/` is upstream's Cloudflare Worker for reading full Spotify playlists (see `worker/README.md`).
- `docs/building.md` covers macOS and Linux builds and where to get Onyx and 7-Zip.
