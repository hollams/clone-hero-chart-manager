# YARG additions to Chart Manager

Everything below was added on top of the fork. Nothing here changes the original Library features.

## Song database (Library > Tools > Song database)
- SQLite index of your song folders (title, artist, album, genre, charter, year, length, parts, video, hashes).
  Rescans are incremental, and are skipped if one finished in the last 10 minutes (the Rescan button forces one).
  A drive that is unplugged keeps its songs in the list instead of wiping them.
- Search, sort and filters, including a **Has venue** chip (the chart has a VENUE track; tagged "· venue" in the Video column).
- Export a YARG playlist (a `.json` file of chart hashes, for YARG's `playlists` folder) or a CSV.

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
  (full mix of all audio tracks). A hint under the delay says which way to go: **−** when the video is ahead of the song,
  **+** when it is behind. With Split L/R on, it goes by which speaker you hear first (left = video, right = song).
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

## Albums (Library > Tools > Albums)
- Lists the albums you have songs from. Open one to see its full tracklist and which songs you're missing.
  Any other album can be looked up by typing it in the search box and choosing "Look up online".
- Tracklists come from MusicBrainz (free, no account). It is often busy, so a first lookup can take up to a minute;
  answers are saved in `library.db`. The artist and album name are sent to MusicBrainz, nothing else about your library.
- "All albums" at the top left goes back to the list, and so do Esc, Alt+Left and the mouse's back button.
- Starts with the original standard edition; pick another edition from the menu, or use "Change album" if it's the wrong one.
- A song you have from another album counts, and is labelled with that album (and "live", "acoustic" and so on).
- **My instrument** (Drums unless you change it; shared with the Wishlist): only songs with that part count. One you have
  without it shows as "Have it, no drums" and counts as missing. Your songs' parts are read from the notes, not song.ini,
  which is often wrong. "Get chart" only offers charts that list the part.
- Missing songs show whether the chart catalog has a chart, with a download button. "I have this" and "Ignore this track"
  fix wrong matches and leave out intros and skits.

## Wishlist (Library > Tools > Wishlist)
- Songs to find or get made, with notes. Add them from an album or by hand.
- Each song remembers the instrument it was added for ("needs drums"), also in copied and exported lists.
- A song ticks itself off when it turns up in your library with that part. A live version doesn't tick off a studio one, and songs you
  already had when you added the wish don't count. "Still want it" puts it back.
- The number beside Wishlist in the Tools menu is how many wanted songs have a chart with the part they need. It updates
  when the chart catalog does. The "Chart available" filter shows those songs.
- "Copy list" and "Export CSV" use the songs shown, for example only the "Get made" ones.
- Finished downloads now go into the song database right away, without a rescan.

## Without drums (Library > Tools > Without drums)
- Songs you only have without your instrument (the name follows **My instrument**), and the charts that do have it.
  Songs you also have in a copy with the part are left out, and so are charts of another version, such as a live one.
- "By the same charter" means the only charts found are by whoever made yours, so it may be the same chart, listed wrongly.
- Downloading a chart adds it next to the one you have; the old one isn't replaced or removed.

## Safety fixes (apply to the whole app)
- A download can't be written outside its temp folder, whatever the link's file name says.
- A video move that fails partway (disk full, file locked) leaves both videos as they were.
- `song.ini` is always replaced in one step. Editing details keeps the file's own encoding, so accents in older files
  survive, and a file that can't be read right now is left alone instead of being started over.
- `config.json` is replaced in one step too, and the last good one is kept as `config.backup.json`. A damaged file is set
  aside as `config.damaged.json`, the backup is used, and the app says so.
- `npm test` (from `app`) checks all of this; the tests are in `app/test` and only use temporary folders.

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
