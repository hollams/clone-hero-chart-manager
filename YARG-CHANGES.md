# YARG additions to Chart Manager

Everything below was added on top of the fork. Nothing here changes the original Library features.

## Song database (Library > Tools > Song database)
- SQLite index of your song folders (title, artist, album, genre, charter, year, length, parts, video, hashes).
  Rescans are incremental, and are skipped if one finished in the last 10 minutes (the Rescan button forces one).
  A drive that is unplugged keeps its songs in the list instead of wiping them.
- Search, sort and filters, including a **Has venue** chip (the chart has a VENUE track; tagged "· venue" in the Video column).
- Export a YARG playlist (JSON of chart hashes) or a CSV.

## Video filters
- No video, Has video, No delay set, Video in library, **Multiple videos** (shows a ×N badge),
  **Auto-synced**, **Synced by hand**, **Not synced yet** (has a video, no mark).
- Marks are stored in the app's database, not in song.ini. "Mark as synced" tags songs you checked
  (for example ones already within range or pre-cut); "Clear mark" removes it.

## Video sync (built in, replaces YargVideoDelay.exe)
- Opens from the Song database (▶ on a row, or "Sync video…") and from the Video library ("Sync").
- Video on the left, song audio on the right (pick which audio file). Same hotkeys as the old tool:
  Ctrl+F1 mark video, Ctrl+F2 mark audio, Ctrl+F3 save, Ctrl+F4 move video only, Ctrl+F5 clear, Esc close.
- Delay = video time − audio time. Fine-tune in 10/50 ms steps; **Preview sync** plays both together
  (full mix of all audio tracks).
- Save writes `video_start_time` to song.ini (byte-safe, so accented names survive; optional song.ini.bak)
  and moves the video in as `video.<ext>`. An existing video is kept as `video.previous.<ext>`
  (then `video.previous-2.<ext>`, and so on, so none is overwritten).
  Logged to DelayLog.txt / DelayLog.csv in the app's data folder.

## Auto-detect and batch auto-sync
- **Auto-detect** matches the video's audio against the song to find the delay, with a high / medium / low confidence.
- **Batch auto-sync** runs it over selected songs. Results have checkboxes (high confidence pre-ticked),
  a per-row Check, an Old column, and "keep within 30 ms" so good delays are left alone.
  **Save checked** writes them; each batch item can be undone, which also puts a replaced video back.
- Checking a non-high song and saving moves straight on to the next one needing a check.
- Songs already marked synced are skipped (checkbox "Skip songs already synced here").
- Starting a new batch cancels a stale one that is still running.

## Sync queue
- Queue songs and step through them, saving each in turn.

## Video library (Library > Tools > Video library)
- Indexes your video folders (starts with H:\YargConvert\Videos; add or remove folders at the top).
- Reads artist and title from names like "Artist - Title (Official Video) (1080p_24fps_...).mp4" and matches them to charted songs
  (Korean and Cyrillic titles included).
- Filters: **Ready to sync**, **Song already has a video**, **No chart yet**, All.
- "Match to a song…" fixes a wrong or missing match by hand, or marks a video as having no chart.
- "Find chart" searches the chart catalog for videos with no chart yet.

## Building a real app
- Run `BUILD-APP.cmd` (repo root). It runs `npm run dist:yarg` and opens `app\dist`.
- Uses `app/build/electron-builder.yarg.cjs`: product name "Yarg Chart Manager", installer plus portable,
  and auto-update from the upstream project is turned off. It has its own app ID, so it installs next to the original app.
- Bundles 7-Zip from `native/7zip` and Onyx from `native/onyx` if they're there (not in git; the original app has
  copies in its `resources/tools` and `resources/onyx` folders).
- `app/build/prepare-wincodesign.cjs` runs first and unpacks electron-builder's Windows tools without their macOS files,
  which Windows can't unpack unless Developer Mode is on.

## Install notes
- On very new Node versions, `fix-install.cmd` works around the better-sqlite3 and Electron install failures.
