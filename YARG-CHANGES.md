# YARG additions to Chart Manager

## Song database (Library > Tools > Song database)
- Indexes every song folder (Songs plus "Other folders") into `library.db` in the app's data folder.
  The first scan reads everything. After that, Rescan only re-reads folders whose song.ini, chart or file list changed.
- Search across artist, title, album, charter, genre and folder name.
- Filters: has video / no video / video with no delay set / delay set, no chart, no song.ini,
  no album art, instrument parts, genre, decade. Click a column header to sort.
- Select with click, Ctrl+click, Shift+click, Ctrl+A. Double-click opens the folder.

## Actions on selected songs
- **Save as YARG playlist**: writes a `.yargplaylist`, using the same format and hashes (uppercase SHA1 of the chart file) as the old Yarg Song Hash.ahk.
- **Export CSV**: replaces Folder Lister / MP4 / WebM finder output, with more columns.
- **Sync video...**: opens YargVideoDelay.exe straight to that song folder (it asks where the exe is the first time).
  When you close the tool, the row refreshes so the new delay shows up.

## YargVideoDelay
- Now accepts a song folder as its first command-line argument and opens both panels there,
  with the song audio highlighted. Rebuild it once (`dotnet publish -c Release`) to pick this up.

## Files changed
- New: `app/src/main/core/songdb.ts`, `app/src/main/songdbIpc.ts`,
  `app/src/renderer/src/components/SongDbView.tsx`, `SongDbView.css`
- Edited (small): `app/src/main/ipc.ts`, `app/src/preload/index.ts`, `app/src/shared/types.ts`,
  `app/src/renderer/src/components/LibraryView.tsx`

## Running it
```
cd app
npm install
npm run dev
```
