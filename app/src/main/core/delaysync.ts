// Video sync (YARG additions): the parts of the old YargVideoDelay tool that
// touch files. Same behaviour as the C# tool:
//  - delay = video time − audio time, written as video_start_time in song.ini
//    (any old line removed, optional song.ini.bak first)
//  - the video moves into the song folder as video.<ext>
//  - each save is logged to DelayLog.txt and DelayLog.csv (pipe-delimited)

import { app } from 'electron'
import { existsSync, promises as fsp } from 'fs'
import { basename, dirname, extname, join } from 'path'
import type { SyncAudioFile } from '../../shared/types'
import { closeVideoStreams } from './localvideo'

const AUDIO_EXT = ['.ogg', '.opus', '.mp3', '.wav']
const AUDIO_ORDER = ['song', 'guitar', 'rhythm', 'vocals', 'vocals_1', 'drums', 'drums_1', 'bass', 'keys']

/** Audio files in a song folder, the main mix first (like PickSongAudio in the C# tool). */
export async function songAudioFiles(songAbs: string): Promise<SyncAudioFile[]> {
  let names: string[]
  try {
    names = await fsp.readdir(songAbs)
  } catch {
    return []
  }
  const files = names.filter((n) => AUDIO_EXT.includes(extname(n).toLowerCase()) && !/^(preview|crowd)/i.test(n))
  const rank = (n: string): number => {
    const i = AUDIO_ORDER.indexOf(n.toLowerCase().replace(/\.[^.]+$/, ''))
    return i < 0 ? 99 : i
  }
  files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return files.map((n) => ({ name: n, abs: join(songAbs, n) }))
}

function fmt(ms: number): string {
  const sign = ms < 0 ? '-' : ''
  const a = Math.abs(Math.round(ms))
  const m = Math.floor(a / 60000)
  const s = Math.floor((a % 60000) / 1000)
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(a % 1000).padStart(3, '0')}`
}

function logDir(): string {
  return app.getPath('userData')
}

export function delayLogPath(): string {
  return join(logDir(), 'DelayLog.csv')
}

/**
 * Edit song.ini without touching any other byte. Reading as latin1 maps every
 * byte to one character, so UTF-8 and Windows-1252 files (accented artist
 * names) come back out exactly as they went in; only a UTF-16 file needs its
 * own handling.
 */
async function editIni(ini: string, edit: (text: string) => string): Promise<void> {
  const buf = await fsp.readFile(ini)
  const utf16 = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
  const text = utf16 ? buf.toString('utf16le') : buf.toString('latin1')
  const out = edit(text)
  await fsp.writeFile(ini, utf16 ? Buffer.from(out, 'utf16le') : Buffer.from(out, 'latin1'))
}

const START_LINE = /^[ \t]*video_start_time[ \t]*=.*(\r?\n)?/gim

/** Write video_start_time to song.ini. Returns the backup path if one was made. */
export async function applyDelay(
  songAbs: string,
  videoMs: number,
  audioMs: number,
  backup: boolean
): Promise<{ delay: number; backup: string | null }> {
  const ini = join(songAbs, 'song.ini')
  if (!existsSync(ini)) throw new Error(`No song.ini in ${songAbs}`)
  const delay = Math.round(videoMs - audioMs)
  let bak: string | null = null
  if (backup) {
    bak = ini + '.bak'
    await fsp.copyFile(ini, bak)
  }
  await editIni(ini, (t) => t.replace(START_LINE, '').replace(/(\r?\n)+$/, '') + `\r\nvideo_start_time = ${delay}\r\n`)

  // Logs, same formats as the C# tool.
  const folder = basename(songAbs)
  const i = folder.indexOf(' - ')
  const artist = i >= 0 ? folder.slice(0, i) : ''
  const title = i >= 0 ? folder.slice(i + 3) : folder
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${now.toTimeString().slice(0, 8)}`
  try {
    await fsp.appendFile(join(logDir(), 'DelayLog.txt'), `[${stamp}] ${songAbs} → video_start_time = ${delay} ms\r\n`, 'utf-8')
    const csv = delayLogPath()
    if (!existsSync(csv)) await fsp.appendFile(csv, 'Artist|Song|AudioTime|VideoTime|DelayMs|Folder\r\n', 'utf-8')
    await fsp.appendFile(csv, `${artist}|${title}|${fmt(audioMs)}|${fmt(videoMs)}|${delay}|${songAbs}\r\n`, 'utf-8')
  } catch {
    /* logging is best effort */
  }
  return { delay, backup: bak }
}

/** Move a video into the song folder as video.<ext> (overwrites an existing one with that name). */
export async function moveVideoIntoSong(videoAbs: string, songAbs: string): Promise<string> {
  if (!existsSync(videoAbs)) throw new Error(`Video not found: ${videoAbs}`)
  const target = join(songAbs, 'video' + extname(videoAbs).toLowerCase())
  if (target.toLowerCase() === videoAbs.toLowerCase()) return target
  if (dirname(videoAbs).toLowerCase() === songAbs.toLowerCase() && existsSync(target)) {
    // Already in the folder under another name, and video.<ext> exists: keep both safe.
    throw new Error(`${basename(target)} already exists in the song folder`)
  }
  // A different video already named video.* in the song: keep it as
  // video.previous.<ext> (YARG ignores that name) instead of overwriting it.
  try {
    for (const n of await fsp.readdir(songAbs)) {
      if (/^video\.[^.]+$/i.test(n) && join(songAbs, n).toLowerCase() !== videoAbs.toLowerCase()) {
        const keep = join(songAbs, `video.previous${extname(n).toLowerCase()}`)
        await fsp.rm(keep, { force: true })
        await fsp.rename(join(songAbs, n), keep)
      }
    }
  } catch {
    /* if it can't be set aside, the move below reports the problem */
  }
  closeVideoStreams(videoAbs)
  // The player may still hold the file for a moment (like VLC in the C# tool).
  for (let attempt = 0; ; attempt++) {
    try {
      try {
        await fsp.rename(videoAbs, target)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
        // Different drive (e.g. H: → C:): copy, then remove the original.
        await fsp.copyFile(videoAbs, target)
        await fsp.unlink(videoAbs)
      }
      return target
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if ((code === 'EBUSY' || code === 'EPERM') && attempt < 15) {
        await new Promise((r) => setTimeout(r, 200))
        continue
      }
      throw e
    }
  }
}

/** Current video_start_time in song.ini (null if not set). */
export async function readStartTime(songAbs: string): Promise<number | null> {
  try {
    const t = await fsp.readFile(join(songAbs, 'song.ini'), 'utf-8')
    const m = /^[ \t]*video_start_time[ \t]*=[ \t]*(-?\d+)/im.exec(t)
    return m ? parseInt(m[1], 10) : null
  } catch {
    return null
  }
}

/** Put video_start_time back to a value, or remove it (null). Used by undo. */
export async function setStartTime(songAbs: string, value: number | null): Promise<void> {
  const ini = join(songAbs, 'song.ini')
  await editIni(ini, (t) => t.replace(START_LINE, '').replace(/(\r?\n)+$/, '') + (value !== null ? `\r\nvideo_start_time = ${value}` : '') + '\r\n')
}

/** Move a video back where it came from (undo). */
export async function moveVideoBack(from: string, to: string): Promise<void> {
  if (!existsSync(from)) throw new Error(`Video not found: ${from}`)
  if (existsSync(to)) throw new Error(`Something is already at ${to}`)
  closeVideoStreams(from)
  try {
    await fsp.rename(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    await fsp.copyFile(from, to)
    await fsp.unlink(from)
  }
}
