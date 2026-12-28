// Preload: bezpečné vystavení API do renderer procesu přes contextBridge.

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppConfig,
  CatalogQuery,
  CatalogStatus,
  Database,
  DownloadJob,
  DupGroup,
  FilterOptions,
  ExistingMatch,
  ExtraFolderInfo,
  LibEntry,
  LibListing,
  LibSongInfo,
  PlayerTrack,
  PlaylistAddResult,
  PlaylistInfo,
  PlaylistResolveResult,
  PlaylistSong,
  PreviewResult,
  SngPreview,
  SongAudio,
  ReleaseNotes,
  RhythmVerseSystem,
  SearchFilters,
  SearchResponse,
  SongDetail,
  SongMeta,
  AlbumCandidate,
  AlbumDetail,
  AlbumOpenResult,
  LibraryBadges,
  MyInstrument,
  PartSong,
  OwnedAlbum,
  WishInput,
  WishKind,
  WishRow,
  SongDbRow,
  SongDbScanResult,
  VideoLibRow,
  YtJobUpdate,
  YtRequest,
  YtResult,
  YtStatus,
  SyncAudioFile,
  AutoSyncResult,
  BatchItem,
  BatchOptions,
  BatchUndo,
  BatchUpdate,
  BatchSaveEntry,
  SongResult,
  SortKey,
  SortDir,
  UpdateAvailable,
  UpdateCheckResult
} from '../shared/types'

const api = {
  /** OS, na kterém běžíme — renderer podle toho ladí UI (mac vs Windows). */
  platform: process.platform as NodeJS.Platform,

  search: (
    text: string,
    page: number,
    records: number,
    system?: RhythmVerseSystem,
    database?: Database,
    filters?: SearchFilters,
    sort?: SortKey,
    sortDir?: SortDir
  ) =>
    ipcRenderer.invoke(
      'search',
      text,
      page,
      records,
      system,
      database,
      filters,
      sort,
      sortDir
    ) as Promise<SearchResponse>,
  getFilterOptions: (system?: RhythmVerseSystem) =>
    ipcRenderer.invoke('search:filterOptions', system) as Promise<FilterOptions>,

  // ---- Lokální katalog metadat ----
  catalogStatus: () => ipcRenderer.invoke('catalog:status') as Promise<CatalogStatus>,
  onCatalogStatus: (cb: (s: CatalogStatus) => void) => {
    const handler = (_e: unknown, s: CatalogStatus): void => cb(s)
    ipcRenderer.on('catalog:status', handler)
    return () => ipcRenderer.removeListener('catalog:status', handler)
  },
  catalogGenres: () => ipcRenderer.invoke('catalog:genres') as Promise<{ label: string; count: number }[]>,
  catalogQuery: (q: CatalogQuery) =>
    ipcRenderer.invoke('catalog:query', q) as Promise<SearchResponse>,
  catalogSetOwned: (keys: string[]) =>
    ipcRenderer.invoke('catalog:setOwned', keys) as Promise<void>,

  /** Načte skladby z odkazu na playlist (v1: veřejný Spotify přes embed). */
  resolvePlaylist: (url: string) =>
    ipcRenderer.invoke('playlist:resolve', url) as Promise<PlaylistResolveResult>,

  enqueueDownload: (
    song: SongResult,
    targetSubfolder?: string,
    opts?: { convert?: boolean; rbFormat?: 'convert' | 'original' }
  ) =>
    ipcRenderer.invoke('jobs:enqueue', song, targetSubfolder, opts) as Promise<string>,

  enqueueLocalFile: (localPath: string, song: SongResult, targetSubfolder?: string) =>
    ipcRenderer.invoke('jobs:enqueueLocal', localPath, song, targetSubfolder) as Promise<string>,

  enqueueLocalBatch: (paths: string[], targetSubfolder?: string) =>
    ipcRenderer.invoke('jobs:enqueueLocalBatch', paths, targetSubfolder) as Promise<string[]>,

  songDbList: () => ipcRenderer.invoke('songdb:list') as Promise<SongDbRow[]>,
  songDbScan: (full: boolean, force?: boolean) => ipcRenderer.invoke('songdb:scan', full, force) as Promise<SongDbScanResult>,
  songDbLastScan: () => ipcRenderer.invoke('songdb:lastScan') as Promise<number | null>,
  onSongDbProgress: (cb: (p: { done: number; total: number }) => void) => {
    const handler = (_e: unknown, p: { done: number; total: number }): void => cb(p)
    ipcRenderer.on('songdb:progress', handler)
    return () => ipcRenderer.removeListener('songdb:progress', handler)
  },
  onSongDbChanged: (cb: () => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('songdb:changed', handler)
    return () => ipcRenderer.removeListener('songdb:changed', handler)
  },
  songDbExportYargPlaylist: (absList: string[], name: string, author: string) =>
    ipcRenderer.invoke('songdb:exportYargPlaylist', absList, name, author) as Promise<{ path: string; count: number; skipped: number } | null>,
  songDbMarkSynced: (absList: string[], how: 'manual' | null) => ipcRenderer.invoke('songdb:markSynced', absList, how) as Promise<void>,
  songDbExportCsv: (absList: string[] | null) => ipcRenderer.invoke('songdb:exportCsv', absList) as Promise<string | null>,
  songDbSyncVideo: (abs: string) => ipcRenderer.invoke('songdb:syncVideo', abs) as Promise<boolean>,
  songDbReveal: (abs: string) => ipcRenderer.send('songdb:reveal', abs),
  songDbGetSetting: (key: string) => ipcRenderer.invoke('songdb:getSetting', key) as Promise<string | null>,
  songDbSetSetting: (key: string, value: string) => ipcRenderer.invoke('songdb:setSetting', key, value) as Promise<void>,
  songDbGet: (abs: string) => ipcRenderer.invoke('songdb:get', abs) as Promise<SongDbRow | null>,
  myInstrument: () => ipcRenderer.invoke('albums:instrument') as Promise<MyInstrument>,
  setMyInstrument: (i: MyInstrument) => ipcRenderer.invoke('albums:setInstrument', i) as Promise<void>,
  albumsList: () => ipcRenderer.invoke('albums:list') as Promise<OwnedAlbum[]>,
  albumsOpen: (key: string) => ipcRenderer.invoke('albums:open', key) as Promise<AlbumOpenResult>,
  albumsCancel: () => ipcRenderer.send('albums:cancel'),
  albumsChoices: (key: string) => ipcRenderer.invoke('albums:choices', key) as Promise<AlbumCandidate[]>,
  albumsSearch: (text: string) => ipcRenderer.invoke('albums:search', text) as Promise<AlbumCandidate[]>,
  albumsPick: (c: AlbumCandidate, key: string | null) => ipcRenderer.invoke('albums:pick', c, key) as Promise<AlbumDetail>,
  albumsSetEdition: (id: string, releaseId: string, key: string | null) =>
    ipcRenderer.invoke('albums:setEdition', id, releaseId, key) as Promise<AlbumDetail>,
  albumsRefresh: (id: string, key: string | null) => ipcRenderer.invoke('albums:refresh', id, key) as Promise<AlbumDetail | null>,
  albumsMark: (id: string, track: string, mark: 'have' | 'ignore' | null) => ipcRenderer.invoke('albums:mark', id, track, mark) as Promise<void>,
  libraryBadges: () => ipcRenderer.invoke('albums:badges') as Promise<LibraryBadges>,
  onLibraryBadges: (cb: (b: LibraryBadges) => void) => {
    const handler = (_e: unknown, b: LibraryBadges): void => cb(b)
    ipcRenderer.on('albums:badges', handler)
    return () => ipcRenderer.removeListener('albums:badges', handler)
  },
  songsWithoutPart: () => ipcRenderer.invoke('albums:withoutPart') as Promise<{ rows: PartSong[]; catalogReady: boolean }>,
  wishlistList: () => ipcRenderer.invoke('wishlist:list') as Promise<{ rows: WishRow[]; catalogReady: boolean }>,
  wishlistAdd: (items: WishInput[]) => ipcRenderer.invoke('wishlist:add', items) as Promise<number>,
  wishlistUpdate: (id: number, patch: { kind?: WishKind; notes?: string; done?: boolean }) =>
    ipcRenderer.invoke('wishlist:update', id, patch) as Promise<void>,
  wishlistRemove: (ids: number[]) => ipcRenderer.invoke('wishlist:remove', ids) as Promise<void>,
  wishlistExportCsv: (ids: number[]) => ipcRenderer.invoke('wishlist:exportCsv', ids) as Promise<string | null>,
  videoLibList: () => ipcRenderer.invoke('videolib:list') as Promise<VideoLibRow[]>,
  videoLibScan: () => ipcRenderer.invoke('videolib:scan') as Promise<{ total: number; ms: number }>,
  videoLibLastScan: () => ipcRenderer.invoke('videolib:lastScan') as Promise<number | null>,
  videoLibFolders: () => ipcRenderer.invoke('videolib:folders') as Promise<string[]>,
  videoLibAddFolder: () => ipcRenderer.invoke('videolib:addFolder') as Promise<string[]>,
  videoLibRemoveFolder: (path: string) => ipcRenderer.invoke('videolib:removeFolder', path) as Promise<string[]>,
  videoLibSetMatch: (path: string, songAbs: string | null) => ipcRenderer.invoke('videolib:setMatch', path, songAbs) as Promise<void>,
  videoLibForSongs: () => ipcRenderer.invoke('videolib:forSongs') as Promise<Record<string, string>>,
  videoLibForSong: (songAbs: string) => ipcRenderer.invoke('videolib:forSong', songAbs) as Promise<VideoLibRow[]>,
  videoLibOpen: (path: string) => ipcRenderer.send('videolib:open', path),
  videoLibShow: (path: string) => ipcRenderer.send('videolib:show', path),
  syncAudioFiles: (songAbs: string) => ipcRenderer.invoke('sync:audioFiles', songAbs) as Promise<SyncAudioFile[]>,
  syncPickVideo: () => ipcRenderer.invoke('sync:pickVideo') as Promise<string | null>,
  syncApply: (songAbs: string, videoMs: number, audioMs: number, backup: boolean, auto?: boolean) =>
    ipcRenderer.invoke('sync:apply', songAbs, videoMs, audioMs, backup, auto) as Promise<{ delay: number; backup: string | null }>,
  syncMoveVideo: (videoAbs: string, songAbs: string) => ipcRenderer.invoke('sync:moveVideo', videoAbs, songAbs) as Promise<string>,
  syncReleaseVideo: (path: string) => ipcRenderer.invoke('sync:releaseVideo', path) as Promise<void>,
  syncOpenLog: () => ipcRenderer.send('sync:openLog'),
  syncAutoDetect: (songAbs: string, videoAbs: string) => ipcRenderer.invoke('sync:autoDetect', songAbs, videoAbs) as Promise<AutoSyncResult>,
  syncPickFfmpeg: () => ipcRenderer.invoke('sync:pickFfmpeg') as Promise<string | null>,
  syncMixAudio: (songAbs: string) => ipcRenderer.invoke('sync:mixAudio', songAbs) as Promise<string>,
  ytStatus: () => ipcRenderer.invoke('ytdl:status') as Promise<YtStatus>,
  ytInstall: () => ipcRenderer.invoke('ytdl:install') as Promise<string>,
  ytSearch: (query: string) => ipcRenderer.invoke('ytdl:search', query) as Promise<YtResult[]>,
  ytGet: (jobId: string, req: YtRequest) => ipcRenderer.send('ytdl:get', jobId, req),
  ytCancel: (jobId: string) => ipcRenderer.invoke('ytdl:cancel', jobId) as Promise<void>,
  onYtUpdate: (cb: (u: YtJobUpdate) => void) => {
    const h = (_e: Electron.IpcRendererEvent, u: YtJobUpdate): void => cb(u)
    ipcRenderer.on('ytdl:update', h)
    return () => ipcRenderer.removeListener('ytdl:update', h)
  },
  batchStart: (items: BatchItem[], opts: BatchOptions) => ipcRenderer.invoke('batch:start', items, opts) as Promise<void>,
  batchCancel: () => ipcRenderer.send('batch:cancel'),
  batchUndo: (u: BatchUndo) => ipcRenderer.invoke('batch:undo', u) as Promise<void>,
  batchSave: (entries: BatchSaveEntry[], opts: { move: boolean; backup: boolean }) =>
    ipcRenderer.invoke('batch:save', entries, opts) as Promise<{ index: number; undo?: BatchUndo; error?: string }[]>,
  onBatchUpdate: (cb: (u: BatchUpdate) => void) => {
    const h = (_e: unknown, u: BatchUpdate): void => cb(u)
    ipcRenderer.on('batch:update', h)
    return () => ipcRenderer.removeListener('batch:update', h)
  },
  listSongFolders: () => ipcRenderer.invoke('library:listFolders') as Promise<string[]>,
  ownedSongKeys: () => ipcRenderer.invoke('library:ownedKeys') as Promise<string[]>,
  /** Relativní cesty (k Songs) položek knihovny odpovídajících písni (duplikáty = víc). */
  ownedFolders: (artist: string, title: string) =>
    ipcRenderer.invoke('library:ownedFolders', artist, title) as Promise<string[]>,

  libList: (rel: string) => ipcRenderer.invoke('lib:list', rel) as Promise<LibListing>,
  libFolderCounts: (rel: string) =>
    ipcRenderer.invoke('lib:folderCounts', rel) as Promise<Record<string, number>>,
  libCreateFolder: (rel: string, name: string) =>
    ipcRenderer.invoke('lib:createFolder', rel, name) as Promise<void>,
  libRename: (relItem: string, newName: string) =>
    ipcRenderer.invoke('lib:rename', relItem, newName) as Promise<void>,
  libTrash: (relItem: string) => ipcRenderer.invoke('lib:trash', relItem) as Promise<void>,
  libUnpackSng: (relItem: string) => ipcRenderer.invoke('lib:unpackSng', relItem) as Promise<string>,
  libFindBroken: (rel: string) => ipcRenderer.invoke('lib:findBroken', rel) as Promise<LibEntry[]>,
  libFindSongs: (rel: string) => ipcRenderer.invoke('lib:findSongs', rel) as Promise<LibEntry[]>,
  libSongLevels: (rels: string[]) => ipcRenderer.invoke('lib:songLevels', rels) as Promise<Record<string, string>>,
  libExtraFolders: () => ipcRenderer.invoke('lib:extraFolders') as Promise<ExtraFolderInfo[]>,
  libAddExtraFolder: (absPath: string) => ipcRenderer.invoke('lib:addExtraFolder', absPath) as Promise<ExtraFolderInfo>,
  libRemoveExtraFolder: (id: string) => ipcRenderer.invoke('lib:removeExtraFolder', id) as Promise<void>,
  libFindExisting: (srcRels: string[], destRel: string) =>
    ipcRenderer.invoke('lib:findExisting', srcRels, destRel) as Promise<ExistingMatch[]>,
  libReplaceBroken: (brokenRel: string, installAbs: string) =>
    ipcRenderer.invoke('lib:replaceBroken', brokenRel, installAbs) as Promise<string>,
  libMoveOut: (relItems: string[], destAbsDir: string) =>
    ipcRenderer.invoke('lib:moveOut', relItems, destAbsDir) as Promise<void>,
  libMove: (src: string, destDir: string) =>
    ipcRenderer.invoke('lib:move', src, destDir) as Promise<void>,
  libCopy: (src: string, destDir: string) =>
    ipcRenderer.invoke('lib:copy', src, destDir) as Promise<void>,
  libOpen: (rel: string) => ipcRenderer.send('lib:open', rel),
  libReveal: (relItem: string) => ipcRenderer.send('lib:reveal', relItem),
  libReadMeta: (relItem: string) =>
    ipcRenderer.invoke('lib:readMeta', relItem) as Promise<SongMeta>,
  libWriteMeta: (relItem: string, fields: SongMeta) =>
    ipcRenderer.invoke('lib:writeMeta', relItem, fields) as Promise<void>,
  libSongInfo: (rels: string[]) =>
    ipcRenderer.invoke('lib:songInfo', rels) as Promise<LibSongInfo[]>,
  libSongDetail: (rel: string) =>
    ipcRenderer.invoke('lib:songDetail', rel) as Promise<SongDetail>,
  libAlbumThumbs: (rels: string[]) =>
    ipcRenderer.invoke('lib:albumThumbs', rels) as Promise<Record<string, string | null>>,
  libAlbumCovers: (rels: string[]) =>
    ipcRenderer.invoke('lib:albumCovers', rels) as Promise<Record<string, string | null>>,
  libFindDuplicates: (scope?: string[]) =>
    ipcRenderer.invoke('lib:findDuplicates', scope) as Promise<DupGroup[]>,
  libListPlaylists: () => ipcRenderer.invoke('lib:listPlaylists') as Promise<PlaylistInfo[]>,
  libAddToPlaylist: (name: string, relItems: string[]) =>
    ipcRenderer.invoke('lib:addToPlaylist', name, relItems) as Promise<PlaylistAddResult>,
  libDeletePlaylist: (name: string) =>
    ipcRenderer.invoke('lib:deletePlaylist', name) as Promise<void>,
  libRenamePlaylist: (oldName: string, newName: string) =>
    ipcRenderer.invoke('lib:renamePlaylist', oldName, newName) as Promise<void>,
  libPlaylistSongs: (name: string) =>
    ipcRenderer.invoke('lib:playlistSongs', name) as Promise<PlaylistSong[]>,
  libRemoveFromPlaylist: (name: string, hashes: string[]) =>
    ipcRenderer.invoke('lib:removeFromPlaylist', name, hashes) as Promise<void>,

  getJobs: () => ipcRenderer.invoke('jobs:getAll') as Promise<DownloadJob[]>,
  clearFinishedJobs: () => ipcRenderer.invoke('jobs:clearFinished') as Promise<void>,
  cancelJob: (id: string) => ipcRenderer.invoke('jobs:cancel', id) as Promise<void>,
  cancelAllJobs: () => ipcRenderer.invoke('jobs:cancelAll') as Promise<void>,

  onJobUpdate: (cb: (job: DownloadJob) => void) => {
    const handler = (_e: unknown, job: DownloadJob) => cb(job)
    ipcRenderer.on('jobs:update', handler)
    return () => ipcRenderer.removeListener('jobs:update', handler)
  },

  getConfig: () => ipcRenderer.invoke('config:get') as Promise<AppConfig>,
  setConfig: (patch: Partial<AppConfig>) =>
    ipcRenderer.invoke('config:set', patch) as Promise<AppConfig>,
  songsDirExists: () => ipcRenderer.invoke('config:songsDirExists') as Promise<boolean>,

  chooseDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('dialog:chooseDir', defaultPath) as Promise<string | null>,
  /** Vrátí absolutní cestu k souboru přetaženému přes HTML5 drag-and-drop.
   *  V novém Electronu už `File.path` neexistuje (security) — místo toho
   *  `webUtils.getPathForFile()` v preloadu. */
  getDroppedFilePath: (file: File): string | null => {
    try {
      return webUtils.getPathForFile(file) || null
    } catch {
      return null
    }
  },
  chooseSongFile: () =>
    ipcRenderer.invoke('dialog:chooseSongFile') as Promise<
      { path: string; name: string } | null
    >,

  peekFileMeta: (path: string) =>
    ipcRenderer.invoke('file:peekMeta', path) as Promise<{
      artist: string
      title: string
    } | null>,

  /** Rozbalí shortlink na finální URL. */
  resolveUrl: (url: string) => ipcRenderer.invoke('url:resolve', url) as Promise<string>,

  /** 30s zvuková ukázka spárovaná podle interpreta + názvu. */
  preview: (artist: string, title: string) =>
    ipcRenderer.invoke('preview:get', artist, title) as Promise<PreviewResult>,
  sngPreview: (url: string) =>
    ipcRenderer.invoke('preview:sng', url) as Promise<SngPreview | null>,
  songAudio: (rel: string) =>
    ipcRenderer.invoke('preview:songAudio', rel) as Promise<SongAudio>,
  playerListFolder: (rel: string) =>
    ipcRenderer.invoke('player:listFolder', rel) as Promise<PlayerTrack[]>,
  playerListPlaylist: (name: string) =>
    ipcRenderer.invoke('player:listPlaylist', name) as Promise<PlayerTrack[]>,
  loudnessGet: (rel: string) =>
    ipcRenderer.invoke('loudness:get', rel) as Promise<{ lufs: number; peak: number } | null>,
  loudnessSet: (rel: string, lufs: number, peak: number) =>
    ipcRenderer.invoke('loudness:set', rel, lufs, peak) as Promise<void>,

  runningGame: () =>
    ipcRenderer.invoke('game:running') as Promise<'clone-hero' | 'yarg' | null>,
  bringGameToFront: (prefer?: 'clone-hero' | 'yarg') =>
    ipcRenderer.invoke('game:bringToFront', prefer) as Promise<
      { ok: true; game?: 'clone-hero' | 'yarg' } | { ok: false; error: string }
    >,
  chExeStatus: () =>
    ipcRenderer.invoke('game:chExeStatus') as Promise<{
      path: string | null
      autoDetected: boolean
    }>,
  yargExeStatus: () =>
    ipcRenderer.invoke('game:yargExeStatus') as Promise<{
      path: string | null
      autoDetected: boolean
    }>,
  /** Znovu automaticky najít hru (bez ohledu na ruční cestu); null = nenalezeno. */
  redetectGame: (game: 'clone-hero' | 'yarg') => ipcRenderer.invoke('game:redetect', game) as Promise<string | null>,
  chooseExeFile: () => ipcRenderer.invoke('dialog:chooseExe') as Promise<string | null>,
  onWindowActive: (cb: (active: boolean) => void) => {
    const handler = (_e: unknown, active: boolean): void => cb(active)
    ipcRenderer.on('window:active', handler)
    return () => ipcRenderer.removeListener('window:active', handler)
  },
  onGameStatus: (cb: (game: 'clone-hero' | 'yarg' | null) => void) => {
    const handler = (_e: unknown, game: 'clone-hero' | 'yarg' | null): void => cb(game)
    ipcRenderer.on('game:status', handler)
    return () => ipcRenderer.removeListener('game:status', handler)
  },

  hideOverlay: () => ipcRenderer.send('overlay:hide'),
  toggleMaximize: () => ipcRenderer.send('overlay:toggleMaximize'),
  isMaximized: () => ipcRenderer.invoke('overlay:isMaximized') as Promise<boolean>,
  onMaximizeChange: (cb: (max: boolean) => void) => {
    const handler = (_e: unknown, max: boolean) => cb(max)
    ipcRenderer.on('overlay:maximized', handler)
    return () => ipcRenderer.removeListener('overlay:maximized', handler)
  },
  quitApp: () => ipcRenderer.send('app:quit'),
  pauseHotkeys: () => ipcRenderer.send('hotkeys:pause'),
  resumeHotkeys: () => ipcRenderer.send('hotkeys:resume'),

  onHotkey: (cb: (action: string) => void) => {
    const handler = (_e: unknown, action: string) => cb(action)
    ipcRenderer.on('hotkey', handler)
    return () => ipcRenderer.removeListener('hotkey', handler)
  },

  openExternal: (url: string) => ipcRenderer.send('shell:openExternal', url),

  // ---- Auto-update ----
  downloadUpdate: () =>
    ipcRenderer.invoke('update:download') as Promise<
      { ok: true } | { ok: false; error: string }
    >,
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (cb: (info: UpdateAvailable) => void) => {
    const handler = (_e: unknown, info: UpdateAvailable): void => cb(info)
    ipcRenderer.on('update:available', handler)
    return () => ipcRenderer.removeListener('update:available', handler)
  },
  onUpdateProgress: (cb: (p: { percent: number }) => void) => {
    const handler = (_e: unknown, p: { percent: number }): void => cb(p)
    ipcRenderer.on('update:progress', handler)
    return () => ipcRenderer.removeListener('update:progress', handler)
  },
  onUpdateDownloaded: (cb: (info: { version: string }) => void) => {
    const handler = (_e: unknown, info: { version: string }): void => cb(info)
    ipcRenderer.on('update:downloaded', handler)
    return () => ipcRenderer.removeListener('update:downloaded', handler)
  },

  appVersion: () => ipcRenderer.invoke('app:version') as Promise<string>,
  catalogSyncNow: () => ipcRenderer.invoke('catalog:syncNow') as Promise<void>,
  catalogRefreshAll: () => ipcRenderer.invoke('catalog:refreshAll') as Promise<void>,
  settingsExport: () => ipcRenderer.invoke('settings:export') as Promise<boolean>,
  settingsImport: () => ipcRenderer.invoke('settings:import') as Promise<AppConfig | null>,
  settingsReset: () => ipcRenderer.invoke('settings:reset') as Promise<AppConfig | null>,
  openDataFolder: () => ipcRenderer.invoke('app:openDataFolder') as Promise<void>,
  cacheSize: () => ipcRenderer.invoke('cache:size') as Promise<number>,
  cacheClear: () => ipcRenderer.invoke('cache:clear') as Promise<number>,
  checkForUpdates: () => ipcRenderer.invoke('update:check') as Promise<UpdateCheckResult>,
  setUiScale: (scale: number) => ipcRenderer.invoke('ui:scale', scale) as Promise<void>,
  getReleaseNotes: (version?: string) =>
    ipcRenderer.invoke('app:releaseNotes', version) as Promise<ReleaseNotes | null>,
  getReleaseNotesSince: (since?: string, max?: number) =>
    ipcRenderer.invoke('app:releaseNotesSince', since, max) as Promise<ReleaseNotes[]>,
  getReleaseNotesMilestone: () =>
    ipcRenderer.invoke('app:releaseNotesMilestone') as Promise<ReleaseNotes[]>,
  getReleaseNotesCurrent: () =>
    ipcRenderer.invoke('app:releaseNotesCurrent') as Promise<ReleaseNotes | null>
}

contextBridge.exposeInMainWorld('api', api)
