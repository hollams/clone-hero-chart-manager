// IPC for the song database tool (YARG additions): scan, list, exports, and
// launching the Yarg Video Delay tool for a song folder.

import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import { existsSync, promises as fsp } from 'fs'
import { dirname, join } from 'path'
import { getOverlay } from './overlay'
import { invalidateLibraryIndex } from './core/playlists'
import { allowVideoFile } from './core/localvideo'
import { autoDetectDelay, findFfmpeg, pickFfmpeg } from './core/autosync'
import { cancelBatch, runBatch, saveChecked, undoBatchItem } from './core/batchsync'
import { makeMix } from './core/mixaudio'
import { installYtdlp, ytCancel, ytGet, ytSearch, ytStatus } from './core/ytdl'
import type { AlbumCandidate, MyInstrument, BatchItem, BatchOptions, BatchSaveEntry, BatchUndo, WishInput, WishKind, YtRequest } from '../shared/types'
import {
  addWishes,
  albumChoices,
  libraryBadges,
  listAlbums,
  listWishes,
  markTrack,
  myInstrument,
  openAlbum,
  openCandidate,
  refreshAlbum,
  removeWishes,
  searchAnyAlbum,
  setEdition,
  setMyInstrument,
  songsWithoutPart,
  updateWish,
  wishCsv
} from './core/albums'
import { cancelLookups } from './core/musicbrainz'
import { jobManager } from './core/jobs'
import { applyDelay, delayLogPath, moveVideoIntoSong, songAudioFiles } from './core/delaysync'
import {
  forgetVideo,
  getVideoFolders,
  initVideoLib,
  listVideos,
  releaseVideo,
  scanVideos,
  setVideoFolders,
  setVideoMatch,
  videoLastScan,
  videosForSong,
  videosForSongsWithoutVideo
} from './core/videolib'
import {
  allSongs,
  buildCsv,
  buildYargPlaylist,
  fillInstruments,
  getSetting,
  lastScanMs,
  rescanFolders,
  scanLibrary,
  setSetting,
  setSynced
} from './core/songdb'

function win(): BrowserWindow | undefined {
  return getOverlay() ?? undefined
}

function notifyChanged(): void {
  win()?.webContents.send('songdb:changed')
  pushBadges()
}

/** Tells the Tools menu, soon and once, after anything that can change its count. */
let badgeTimer: NodeJS.Timeout | null = null
function pushBadges(): void {
  if (badgeTimer) clearTimeout(badgeTimer)
  badgeTimer = setTimeout(() => {
    badgeTimer = null
    try {
      win()?.webContents.send('albums:badges', libraryBadges())
    } catch (e) {
      console.warn('[wishlist] could not count ready charts:', e)
    }
  }, 150)
}

export function registerSongDbIpc(): void {
  initVideoLib()
  ipcMain.handle('songdb:list', () => allSongs())
  ipcMain.handle('songdb:get', (_e, abs: string) => allSongs().find((r) => r.abs === abs) ?? null)
  ipcMain.handle('songdb:setSetting', (_e, key: string, value: string) => setSetting(key, value))

  // ── Album checker and wishlist ──
  ipcMain.handle('albums:instrument', () => myInstrument())
  ipcMain.handle('albums:setInstrument', (_e, i: MyInstrument) => {
    setMyInstrument(i)
    pushBadges()
  })
  ipcMain.handle('albums:badges', async () => {
    await fillInstruments()
    return libraryBadges()
  })
  ipcMain.handle('albums:withoutPart', async () => {
    await fillInstruments()
    return songsWithoutPart()
  })
  ipcMain.handle('albums:list', async () => {
    await fillInstruments()
    return listAlbums()
  })
  ipcMain.handle('albums:open', (_e, key: string) => openAlbum(key))
  ipcMain.on('albums:cancel', () => cancelLookups())
  ipcMain.handle('albums:choices', (_e, key: string) => albumChoices(key))
  ipcMain.handle('albums:search', (_e, text: string) => searchAnyAlbum(text))
  ipcMain.handle('albums:pick', (_e, c: AlbumCandidate, key: string | null) => openCandidate(c, key))
  ipcMain.handle('albums:setEdition', (_e, id: string, releaseId: string, key: string | null) => setEdition(id, releaseId, key))
  ipcMain.handle('albums:refresh', (_e, id: string, key: string | null) => refreshAlbum(id, key))
  ipcMain.handle('albums:mark', (_e, id: string, track: string, mark: 'have' | 'ignore' | null) => markTrack(id, track, mark))
  ipcMain.handle('wishlist:list', async () => {
    await fillInstruments()
    return listWishes()
  })
  ipcMain.handle('wishlist:add', async (_e, items: WishInput[]) => {
    await fillInstruments()
    pushBadges()
    return addWishes(items)
  })
  ipcMain.handle('wishlist:update', (_e, id: number, patch: { kind?: WishKind; notes?: string; done?: boolean }) => {
    updateWish(id, patch)
    pushBadges()
  })
  ipcMain.handle('wishlist:remove', (_e, ids: number[]) => {
    removeWishes(ids)
    pushBadges()
  })
  ipcMain.handle('wishlist:exportCsv', async (_e, ids: number[]) => {
    const res = await dialog.showSaveDialog(win() as BrowserWindow, {
      title: 'Export wishlist to CSV',
      defaultPath: 'Song wishlist.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (res.canceled || !res.filePath) return null
    await fsp.writeFile(res.filePath, wishCsv(ids), 'utf-8')
    return res.filePath
  })
  // A finished download goes into the song database right away, so albums and
  // the wishlist notice it without a rescan.
  jobManager.on('update', (job: { stage: string; installPath?: string }) => {
    if (job.stage !== 'done' || !job.installPath || !existsSync(job.installPath)) return
    void rescanFolders([job.installPath])
      .then(notifyChanged)
      .catch((e) => console.warn('[songdb] could not add the download:', e))
  })

  // ── Video library ──
  ipcMain.handle('videolib:list', () => listVideos())
  ipcMain.handle('videolib:scan', () => scanVideos())
  ipcMain.handle('videolib:lastScan', () => videoLastScan())
  ipcMain.handle('videolib:folders', () => getVideoFolders())
  ipcMain.handle('videolib:addFolder', async () => {
    const pick = await dialog.showOpenDialog(win() as BrowserWindow, {
      title: 'Add a folder of song videos',
      properties: ['openDirectory']
    })
    if (!pick.canceled && pick.filePaths[0]) setVideoFolders([...getVideoFolders(), pick.filePaths[0]])
    return getVideoFolders()
  })
  ipcMain.handle('videolib:removeFolder', (_e, path: string) => {
    setVideoFolders(getVideoFolders().filter((f) => f !== path))
    return getVideoFolders()
  })
  ipcMain.handle('videolib:setMatch', (_e, path: string, songAbs: string | null) => setVideoMatch(path, songAbs))
  ipcMain.handle('videolib:forSongs', () => videosForSongsWithoutVideo())
  ipcMain.handle('videolib:forSong', (_e, songAbs: string) => videosForSong(songAbs))
  ipcMain.on('videolib:open', (_e, path: string) => {
    if (existsSync(path)) void shell.openPath(path)
  })
  ipcMain.on('videolib:show', (_e, path: string) => {
    if (existsSync(path)) shell.showItemInFolder(path)
  })

  // ── Find videos (yt-dlp) ──
  ipcMain.handle('ytdl:status', () => ytStatus())
  ipcMain.handle('ytdl:install', () => installYtdlp())
  ipcMain.handle('ytdl:search', (_e, query: string) => ytSearch(query))
  ipcMain.on('ytdl:get', (_e, jobId: string, req: YtRequest) => ytGet(jobId, req, (u) => win()?.webContents.send('ytdl:update', u)))
  ipcMain.handle('ytdl:cancel', (_e, jobId: string) => ytCancel(jobId))

  // ── In-app video sync ──
  ipcMain.handle('sync:audioFiles', (_e, songAbs: string) => songAudioFiles(songAbs))
  ipcMain.handle('sync:pickVideo', async () => {
    const pick = await dialog.showOpenDialog(win() as BrowserWindow, {
      title: 'Pick a video',
      defaultPath: getVideoFolders()[0],
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'webm', 'mkv', 'm4v', 'mov'] }]
    })
    if (pick.canceled || !pick.filePaths[0]) return null
    allowVideoFile(pick.filePaths[0])
    return pick.filePaths[0]
  })
  ipcMain.handle('sync:apply', async (_e, songAbs: string, videoMs: number, audioMs: number, backup: boolean, auto?: boolean) => {
    const res = await applyDelay(songAbs, videoMs, audioMs, backup)
    setSynced(songAbs, auto ? 'auto' : 'manual', res.delay)
    await rescanFolders([songAbs])
    notifyChanged()
    return res
  })
  ipcMain.handle('sync:moveVideo', async (_e, videoAbs: string, songAbs: string) => {
    const { target } = await moveVideoIntoSong(videoAbs, songAbs)
    forgetVideo(videoAbs)
    await rescanFolders([songAbs])
    notifyChanged()
    return target
  })
  ipcMain.handle('sync:releaseVideo', (_e, path: string) => releaseVideo(path))
  ipcMain.handle('sync:autoDetect', async (_e, songAbs: string, videoAbs: string) => {
    const ff = await findFfmpeg()
    if (!ff) throw new Error('FFMPEG_NOT_FOUND: ffmpeg was not found on this PC')
    return autoDetectDelay(songAbs, videoAbs, ff)
  })
  ipcMain.handle('sync:pickFfmpeg', () => pickFfmpeg(win()))
  ipcMain.handle('sync:mixAudio', (_e, songAbs: string) => makeMix(songAbs))
  ipcMain.handle('batch:start', async (_e, items: BatchItem[], opts: BatchOptions) => {
    let saved = 0
    try {
      await runBatch(items, opts, (u) => {
        win()?.webContents.send('batch:update', u)
        if (u.type === 'result' && u.status === 'saved' && ++saved % 10 === 0) notifyChanged()
      })
    } finally {
      notifyChanged()
    }
  })
  ipcMain.on('batch:cancel', () => cancelBatch())
  ipcMain.handle('batch:save', async (_e, entries: BatchSaveEntry[], opts: { move: boolean; backup: boolean }) => {
    try {
      return await saveChecked(entries, opts)
    } finally {
      notifyChanged()
    }
  })
  ipcMain.handle('batch:undo', async (_e, u: BatchUndo) => {
    await undoBatchItem(u)
    notifyChanged()
  })
  ipcMain.on('sync:openLog', () => {
    const p = delayLogPath()
    if (existsSync(p)) void shell.openPath(p)
  })
  ipcMain.handle('songdb:lastScan', () => lastScanMs())
  ipcMain.handle('songdb:getSetting', (_e, key: string) => getSetting(key))
  ipcMain.handle('songdb:scan', async (_e, full: boolean, force?: boolean) => {
    const res = await scanLibrary(!!full, (done, total) => win()?.webContents.send('songdb:progress', { done, total }), !!force)
    // Setlist hashing caches folder lists too; keep it in step.
    invalidateLibraryIndex()
    return res
  })
  ipcMain.on('songdb:reveal', (_e, abs: string) => {
    if (existsSync(abs)) shell.openPath(abs)
  })

  ipcMain.handle('songdb:exportYargPlaylist', async (_e, absList: string[], name: string, author: string) => {
    const { json, count, skipped } = buildYargPlaylist(absList, name, author)
    if (!count) throw new Error('None of these songs has a chart file to hash')
    const lastDir = getSetting('yargPlaylistDir')
    const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim() || 'Playlist'
    const res = await dialog.showSaveDialog(win() as BrowserWindow, {
      title: 'Save YARG playlist',
      defaultPath: lastDir ? join(lastDir, `${safe}.yargplaylist`) : `${safe}.yargplaylist`,
      filters: [{ name: 'YARG playlist', extensions: ['yargplaylist'] }]
    })
    if (res.canceled || !res.filePath) return null
    const path = res.filePath.toLowerCase().endsWith('.yargplaylist') ? res.filePath : res.filePath + '.yargplaylist'
    await fsp.writeFile(path, json, 'utf-8')
    setSetting('yargPlaylistDir', dirname(path))
    setSetting('yargPlaylistAuthor', author)
    return { path, count, skipped }
  })

  // Mark songs as synced by hand (or clear the mark) without changing anything on disk.
  ipcMain.handle('songdb:markSynced', (_e, absList: string[], how: 'manual' | null) => {
    for (const a of absList) setSynced(a, how)
    notifyChanged()
  })

  ipcMain.handle('songdb:exportCsv', async (_e, absList: string[] | null) => {
    const res = await dialog.showSaveDialog(win() as BrowserWindow, {
      title: 'Export songs to CSV',
      defaultPath: 'YARG songs.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (res.canceled || !res.filePath) return null
    await fsp.writeFile(res.filePath, buildCsv(absList), 'utf-8')
    return res.filePath
  })

  ipcMain.handle('songdb:syncVideo', async (_e, abs: string) => {
    let exe = getSetting('videoDelayExe')
    if (!exe || !existsSync(exe)) {
      const pick = await dialog.showOpenDialog(win() as BrowserWindow, {
        title: 'Find YargVideoDelay.exe',
        message: 'Pick your Yarg Video Delay tool. You only need to do this once.',
        properties: ['openFile'],
        filters: [{ name: 'Program', extensions: ['exe'] }]
      })
      if (pick.canceled || !pick.filePaths[0]) return false
      exe = pick.filePaths[0]
      setSetting('videoDelayExe', exe)
    }
    const child = spawn(exe, [abs], { cwd: dirname(exe), detached: false, stdio: 'ignore' })
    child.on('error', () => {
      setSetting('videoDelayExe', '')
    })
    // When the tool closes, re-read the folder so a new video or delay shows up.
    child.on('exit', () => {
      void rescanFolders([abs]).then(notifyChanged)
    })
    return true
  })
}
