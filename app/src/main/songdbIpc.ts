// IPC for the song database tool (YARG additions): scan, list, exports, and
// launching the Yarg Video Delay tool for a song folder.

import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import { existsSync, promises as fsp } from 'fs'
import { dirname, join } from 'path'
import { getOverlay } from './overlay'
import { invalidateLibraryIndex } from './core/playlists'
import {
  allSongs,
  buildCsv,
  buildYargPlaylist,
  getSetting,
  lastScanMs,
  rescanFolders,
  scanLibrary,
  setSetting
} from './core/songdb'

function win(): BrowserWindow | undefined {
  return getOverlay() ?? undefined
}

function notifyChanged(): void {
  win()?.webContents.send('songdb:changed')
}

export function registerSongDbIpc(): void {
  ipcMain.handle('songdb:list', () => allSongs())
  ipcMain.handle('songdb:lastScan', () => lastScanMs())
  ipcMain.handle('songdb:getSetting', (_e, key: string) => getSetting(key))
  ipcMain.handle('songdb:scan', async (_e, full: boolean) => {
    const res = await scanLibrary(!!full, (done, total) => win()?.webContents.send('songdb:progress', { done, total }))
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
