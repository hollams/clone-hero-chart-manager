// Video sync (YARG additions): the parts of the old YargVideoDelay tool that
// touch files. Same behaviour as the C# tool:
//  - delay = video time − audio time, written as video_start_time in song.ini
//    (any old line removed, optional song.ini.bak first)
//  - the video moves into the song folder as video.<ext>
//  - each save is logged to DelayLog.txt and DelayLog.csv (pipe-delimited)

import { app } from 'electron'
import { existsSync, promises as fsp } from 'fs'
import { basename, dirname, extname, join } from 'path'
import type { ReplacedVideo, SyncAudioFile } from '../../shared/types'
import { replaceFile } from './inifile'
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
 * own handling. The file is replaced in one step, so it is never half written.
 */
async function editIni(ini: string, edit: (text: string) => string): Promise<void> {
  const buf = await fsp.readFile(ini)
  const utf16 = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
  const text = utf16 ? buf.toString('utf16le') : buf.toString('latin1')
  const out = edit(text)
  await replaceFile(ini, utf16 ? Buffer.from(out, 'utf16le') : Buffer.from(out, 'latin1'))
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

/**
 * Move a file, waiting a little if a player still holds it (like VLC in the
 * C# tool), and copying when it's on another drive (e.g. H: → C:). Never
 * overwrites a file that's already there. If it fails, the original is where
 * it was and nothing is left at the destination.
 */
async function moveFile(from: string, to: string): Promise<void> {
  if (existsSync(to)) throw new Error(`Something is already at ${to}`)
  closeVideoStreams(from)
  try {
    return await whileBusy(() => fsp.rename(from, to))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
  }
  // Another drive: copy under a temporary name, so a half copy never looks like the video.
  const part = `${to}.part`
  try {
    await whileBusy(() => fsp.copyFile(from, part))
    await whileBusy(() => fsp.rename(part, to))
  } catch (e) {
    await fsp.rm(part, { force: true }).catch(() => {})
    throw e
  }
  try {
    await whileBusy(() => fsp.unlink(from))
  } catch (e) {
    await fsp.rm(to, { force: true }) // the original is still there: undo the copy
    throw e
  }
}

/** Run a file operation, trying again for 3 s while another program holds the file. */
async function whileBusy(job: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await job()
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

/** First free name for a replaced video: video.previous.mp4, then video.previous-2.mp4, … */
function previousName(songAbs: string, ext: string): string {
  for (let n = 1; ; n++) {
    const p = join(songAbs, `video.previous${n > 1 ? `-${n}` : ''}${ext}`)
    if (!existsSync(p)) return p
  }
}

/** Give videos that were set aside their own names back. */
export async function restoreReplaced(replaced: ReplacedVideo[]): Promise<void> {
  for (const r of replaced) await moveFile(r.keptAs, r.path)
}

/**
 * Move a video into the song folder as video.<ext>. A different video already
 * named video.* is kept as video.previous.<ext> (YARG ignores that name).
 * If anything fails, the song's own video gets its name back.
 */
export async function moveVideoIntoSong(videoAbs: string, songAbs: string): Promise<{ target: string; replaced: ReplacedVideo[] }> {
  if (!existsSync(videoAbs)) throw new Error(`Video not found: ${videoAbs}`)
  const target = join(songAbs, 'video' + extname(videoAbs).toLowerCase())
  if (target.toLowerCase() === videoAbs.toLowerCase()) return { target, replaced: [] }
  if (dirname(videoAbs).toLowerCase() === songAbs.toLowerCase() && existsSync(target)) {
    // Already in the folder under another name, and video.<ext> exists: keep both safe.
    throw new Error(`${basename(target)} already exists in the song folder`)
  }
  const replaced: ReplacedVideo[] = []
  try {
    for (const n of await fsp.readdir(songAbs)) {
      const path = join(songAbs, n)
      if (!/^video\.(mp4|webm|mkv|avi|mov|m4v)$/i.test(n) || path.toLowerCase() === videoAbs.toLowerCase()) continue
      const keptAs = previousName(songAbs, extname(n).toLowerCase())
      await moveFile(path, keptAs)
      replaced.push({ path, keptAs })
    }
    await moveFile(videoAbs, target)
  } catch (e) {
    try {
      await restoreReplaced(replaced)
    } catch {
      const kept = replaced.map((r) => basename(r.keptAs)).join(', ')
      throw new Error(`${e instanceof Error ? e.message : String(e)}. The song's own video couldn't be renamed back; it is still in the song folder as ${kept}`)
    }
    throw e
  }
  return { target, replaced }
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
  await moveFile(from, to)
}
