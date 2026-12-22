// chm-video:// — streams video files to the in-app video sync tool (YARG
// additions). Works like chm-audio:// in localaudio.ts: Range requests so the
// <video> element only reads what it plays, and a strict allow-list so a page
// can't read arbitrary files: only video files inside the song library, inside
// your video folders, or ones you picked yourself in a file dialog.

import { protocol } from 'electron'
import { createReadStream, type ReadStream } from 'fs'
import { stat } from 'fs/promises'
import { extname, resolve, sep } from 'path'
import { Readable } from 'stream'
import { isInsideAnyRoot } from './roots'

export const VIDEO_SCHEME = 'chm-video'

export const VIDEO_EXT = new Set(['.mp4', '.webm', '.mkv', '.m4v', '.mov'])

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/webm',
  // Full-mix audio for the sync screen (mixaudio.ts)
  '.wav': 'audio/wav'
}

let videoFolders: string[] = []
const picked = new Set<string>()

/** Folders whose videos may be played (set by videolib.ts). */
export function setAllowedVideoFolders(folders: string[]): void {
  videoFolders = folders.map((f) => resolve(f))
}

/** A file the user picked in a dialog may be played too. */
export function allowVideoFile(absPath: string): void {
  picked.add(resolve(absPath).toLowerCase())
}

function inside(abs: string, dir: string): boolean {
  const a = abs.toLowerCase()
  const d = dir.toLowerCase()
  return a === d || a.startsWith(d.endsWith(sep) ? d : d + sep)
}

function isAllowed(absPath: string): boolean {
  const abs = resolve(absPath)
  if (picked.has(abs.toLowerCase())) return true
  if (!VIDEO_EXT.has(extname(abs).toLowerCase())) return false
  if (videoFolders.some((d) => inside(abs, d))) return true
  try {
    return isInsideAnyRoot(abs)
  } catch {
    return false
  }
}

// Open streams hold the file open on Windows; close them before moving it.
const openStreams = new Set<{ path: string; stream: ReadStream }>()
function track(path: string, stream: ReadStream): ReadStream {
  const e = { path: resolve(path).toLowerCase(), stream }
  openStreams.add(e)
  stream.once('close', () => openStreams.delete(e))
  return stream
}

export function closeVideoStreams(absPath: string): void {
  const p = resolve(absPath).toLowerCase()
  for (const e of openStreams) if (e.path === p) e.stream.destroy()
}

export function handleVideoProtocol(): void {
  protocol.handle(VIDEO_SCHEME, async (req) => {
    let absPath: string
    try {
      absPath = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''))
    } catch {
      return new Response(null, { status: 400 })
    }
    if (!isAllowed(absPath)) return new Response(null, { status: 403 })
    let size: number
    try {
      size = (await stat(absPath)).size
    } catch {
      return new Response(null, { status: 404 })
    }
    const type = MIME[extname(absPath).toLowerCase()] ?? 'video/mp4'
    const range = req.headers.get('range')
    const m = range ? /bytes=(\d*)-(\d*)/.exec(range) : null
    if (m) {
      // "bytes=-N" means the last N bytes.
      const suffix = !m[1] && !!m[2]
      const start = suffix ? Math.max(0, size - parseInt(m[2], 10)) : m[1] ? parseInt(m[1], 10) : 0
      const end = !suffix && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1
      if (!(start >= 0 && start <= end && end < size)) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      }
      const body = Readable.toWeb(track(absPath, createReadStream(absPath, { start, end }))) as ReadableStream
      return new Response(body, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          // Needed for the left/right speaker split (Web Audio plays silence without it).
          'Access-Control-Allow-Origin': '*'
        }
      })
    }
    const body = Readable.toWeb(track(absPath, createReadStream(absPath))) as ReadableStream
    return new Response(body, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      }
    })
  })
}
