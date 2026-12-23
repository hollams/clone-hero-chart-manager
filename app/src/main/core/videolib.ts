// Video library (YARG additions): indexes your folders of loose song videos
// (e.g. H:\YargConvert\Videos), works out artist and title from file names
// like "Halestorm - Wicked Ways [Official Video] (1080p_24fps_H264-128kbit_AAC).mp4",
// and matches them to charted songs in the song database. Matches can be fixed
// by hand; those choices are kept.

import { existsSync, promises as fsp } from 'fs'
import { basename, extname, join, resolve, sep } from 'path'
import type { VideoLibRow } from '../../shared/types'
import { closeVideoStreams, setAllowedVideoFolders, VIDEO_EXT } from './localvideo'
import { getSetting, setSetting, songDb } from './songdb'

const DEFAULT_FOLDER = 'H:\\YargConvert\\Videos'

function db(): ReturnType<typeof songDb> {
  const d = songDb()
  d.exec(`CREATE TABLE IF NOT EXISTS videos (
    path TEXT PRIMARY KEY, file TEXT NOT NULL, size INTEGER, mtime_ms INTEGER, scanned_ms INTEGER
  )`)
  // Manual choices: song_abs = a song folder, '' = "no chart for this".
  d.exec(`CREATE TABLE IF NOT EXISTS video_match (path TEXT PRIMARY KEY, song_abs TEXT NOT NULL)`)
  return d
}

// ── Folders ────────────────────────────────────────────────────────────────

export function getVideoFolders(): string[] {
  const raw = getSetting('videoFolders')
  if (raw) {
    try {
      const v = JSON.parse(raw)
      if (Array.isArray(v)) return v.filter((x) => typeof x === 'string')
    } catch {
      /* fall through */
    }
  }
  return existsSync(DEFAULT_FOLDER) ? [DEFAULT_FOLDER] : []
}

export function setVideoFolders(folders: string[]): void {
  const clean = [...new Set(folders.map((f) => resolve(f)))]
  setSetting('videoFolders', JSON.stringify(clean))
  setAllowedVideoFolders(clean)
}

/** Call at startup so the player may stream from these folders. */
export function initVideoLib(): void {
  try {
    setAllowedVideoFolders(getVideoFolders())
  } catch {
    /* DB not ready; set on first use */
  }
}

// ── Name parsing ───────────────────────────────────────────────────────────

const JUNK = /\b(official|video|lyrics?|audio|hd|hq|4k|8k|remaster(ed)?|visuali[sz]er|mv|m\/v|full|version|clip|explicit|uncensored|dirty|clean|1080p|720p|vevo|music)\b/i

export interface ParsedName {
  artist: string
  title: string
  quality: string
}

/** "Artist - Title (Official Video) (1080p_24fps_...).mp4" → parts. */
export function parseVideoName(file: string): ParsedName {
  let s = basename(file, extname(file))
  let quality = ''
  // Trailing downloader tag: (1080p_24fps_H264-128kbit_AAC)
  const q = /\s*\((\d{3,4})p(?:_(\d+)fps)?[^)]*\)\s*$/i.exec(s)
  if (q) {
    quality = `${q[1]}p${q[2] && q[2] !== '24' && q[2] !== '25' && q[2] !== '30' ? q[2] : ''}`
    s = s.slice(0, q.index)
  }
  // Bracketed groups that are only noise: (Official Video), [HD], 【MV】...
  s = s.replace(/[[(（【]([^\])）】]*)[\])）】]/g, (m, inner: string) => (JUNK.test(inner) ? ' ' : m))
  s = s.replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim()
  // Unbracketed noise at the end: "... OFFICIAL MUSIC VIDEO", "... HD"
  s = s.replace(/\s+(official\s+)?(music\s+)?(video|hd|hq)$/i, '').trim()
  // Artist「Title」 (Japanese quotes)
  const jp = /^(.+?)\s*「(.+?)」/.exec(s)
  if (jp) return { artist: jp[1].trim(), title: jp[2].trim(), quality }
  // 'Title' with nothing else useful
  const quoted = /^'([^']+)'$/.exec(s)
  if (quoted) return { artist: '', title: quoted[1], quality }
  // 'Title' by Artist
  const by = /^'(.+?)'\s*(?:by|-)\s+(.+?)(?:\s+-\s+.*)?$/i.exec(s)
  if (by) return { artist: by[2].trim(), title: by[1].trim(), quality }
  const sep = /\s+[-–—]\s+|\s*;\s+|\s+¦\s+|\s+\|\s+/.exec(s) ?? /(?<=\S)-(?=\S)/.exec(s)
  if (sep) {
    return {
      artist: s.slice(0, sep.index).replace(/^#/, '').trim(),
      title: s.slice(sep.index + sep[0].length).trim(),
      quality
    }
  }
  return { artist: '', title: s, quality }
}

/** Lowercase, no accents, no punctuation, "&" → "and", no leading "the". */
export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[’'`´]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\b(feat|ft|featuring)\b.*$/, '')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u0400-\u04ff]+/g, ' ')
    .replace(/^the /, '')
    .replace(/ the /g, ' ')
    .trim()
}

// ── Scanning ───────────────────────────────────────────────────────────────

async function collect(dir: string, out: { path: string; size: number; mtime: number }[], depth = 0): Promise<void> {
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (depth < 3) await collect(p, out, depth + 1)
    } else if (VIDEO_EXT.has(extname(e.name).toLowerCase())) {
      try {
        const st = await fsp.stat(p)
        out.push({ path: p, size: st.size, mtime: Math.round(st.mtimeMs) })
      } catch {
        /* vanished */
      }
    }
  }
}

export async function scanVideos(): Promise<{ total: number; ms: number }> {
  const t0 = Date.now()
  const folders = getVideoFolders()
  setAllowedVideoFolders(folders)
  const found: { path: string; size: number; mtime: number }[] = []
  for (const f of folders) await collect(f, found)
  // A folder that can't be reached right now (drive unplugged) keeps its videos
  // in the list. Checked after the walk, in case it went away part-way.
  const offline = folders.filter((f) => !existsSync(f))
  const d = db()
  const now = Date.now()
  const ins = d.prepare(`INSERT OR REPLACE INTO videos (path, file, size, mtime_ms, scanned_ms) VALUES (?, ?, ?, ?, ?)`)
  d.transaction(() => {
    const del = d.prepare(`DELETE FROM videos WHERE path = ?`)
    for (const { path } of d.prepare(`SELECT path FROM videos`).all() as { path: string }[]) {
      if (!offline.some((f) => inside(path, f))) del.run(path)
    }
    for (const v of found) ins.run(v.path, basename(v.path), v.size, v.mtime, now)
  })()
  setSetting('videoLastScan', String(now))
  const { total } = d.prepare(`SELECT count(*) AS total FROM videos`).get() as { total: number }
  return { total, ms: Date.now() - t0 }
}

export function forgetVideo(path: string): void {
  db().prepare(`DELETE FROM videos WHERE path = ?`).run(path)
}

// ── Matching ───────────────────────────────────────────────────────────────

interface SongLite {
  abs: string
  title: string
  artist: string
  video_file: string | null
  video_start_time: number | null
}

interface Index {
  byTitle: Map<string, SongLite[]>
  byAbs: Map<string, SongLite>
}

function buildIndex(): Index {
  const rows = songDb()
    .prepare(`SELECT abs, title, artist, video_file, video_start_time FROM songs`)
    .all() as SongLite[]
  const byTitle = new Map<string, SongLite[]>()
  const byAbs = new Map<string, SongLite>()
  for (const r of rows) {
    byAbs.set(r.abs, r)
    const k = norm(r.title ?? '')
    if (!k) continue
    const list = byTitle.get(k)
    if (list) list.push(r)
    else byTitle.set(k, [r])
  }
  return { byTitle, byAbs }
}

function artistMatches(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  // "guns n roses" vs "guns n roses", "dj snake lil jon" vs "dj snake"
  const short = a.length < b.length ? a : b
  const long = a.length < b.length ? b : a
  return short.length >= 3 && (` ${long} `.includes(` ${short} `))
}

/** Best song for a parsed name, or null. Tries "Title - Artist" too. */
export function bestMatch(p: ParsedName, idx: Index): SongLite | null {
  const tries: [string, string][] = [[p.artist, p.title]]
  if (p.artist) tries.push([p.title, p.artist])
  let best: { s: SongLite; score: number } | null = null
  for (const [artistRaw, titleRaw] of tries) {
    const a = norm(artistRaw)
    const t = norm(titleRaw)
    if (!t) continue
    const words = t.split(' ')
    // Exact title, plus titles that are the start of the video title
    // ("Since I Dont Have You" vs "Since I Dont Have You live 1991").
    const cands: [SongLite, number][] = []
    for (const s of idx.byTitle.get(t) ?? []) cands.push([s, 3])
    for (let n = words.length - 1; n >= 1; n--) {
      const k = words.slice(0, n).join(' ')
      if (k.length < 4) break
      for (const s of idx.byTitle.get(k) ?? []) cands.push([s, 2])
    }
    for (const [s, titleScore] of cands) {
      const am = artistMatches(a, norm(s.artist ?? ''))
      // Without an artist match only an exact, unique title counts.
      const score = am ? titleScore + 3 : !a && titleScore === 3 && (idx.byTitle.get(t)?.length ?? 0) === 1 ? 3 : 0
      if (score >= 3 && (!best || score > best.score)) best = { s, score }
    }
  }
  return best?.s ?? null
}

function inside(abs: string, dir: string): boolean {
  const a = abs.toLowerCase()
  const d = dir.toLowerCase()
  return a.startsWith(d.endsWith(sep) ? d : d + sep)
}

export function listVideos(): VideoLibRow[] {
  const d = db()
  const idx = buildIndex()
  const manual = new Map(
    (d.prepare(`SELECT path, song_abs FROM video_match`).all() as { path: string; song_abs: string }[]).map((r) => [r.path, r.song_abs])
  )
  const rows = d.prepare(`SELECT path, file, size, mtime_ms FROM videos ORDER BY file COLLATE NOCASE`).all() as {
    path: string
    file: string
    size: number
    mtime_ms: number
  }[]
  return rows.map((r) => {
    const p = parseVideoName(r.file)
    let song: SongLite | null = null
    let manualSet = false
    if (manual.has(r.path)) {
      manualSet = true
      const abs = manual.get(r.path) as string
      song = abs ? idx.byAbs.get(abs) ?? null : null
    } else {
      song = bestMatch(p, idx)
    }
    // A song "has a video" only if it's a different file from this one.
    const songHasVideo = !!(song?.video_file && !inside(r.path, song.abs))
    return {
      path: r.path,
      file: r.file,
      size: r.size,
      mtimeMs: r.mtime_ms,
      artist: p.artist,
      title: p.title,
      quality: p.quality,
      match: song
        ? {
            abs: song.abs,
            artist: song.artist ?? '',
            title: song.title ?? '',
            hasVideo: songHasVideo,
            videoStartTime: song.video_start_time
          }
        : null,
      manual: manualSet,
      noChart: manualSet && !song
    }
  })
}

/** songAbs: a song folder; '' = no chart for this; null = back to automatic. */
export function setVideoMatch(path: string, songAbs: string | null): void {
  const d = db()
  if (songAbs === null) d.prepare(`DELETE FROM video_match WHERE path = ?`).run(path)
  else d.prepare(`INSERT OR REPLACE INTO video_match (path, song_abs) VALUES (?, ?)`).run(path, songAbs)
}

/** Loose videos that match songs with no video yet: song folder → video path. */
export function videosForSongsWithoutVideo(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const v of listVideos()) if (v.match && !v.match.hasVideo && !out[v.match.abs]) out[v.match.abs] = v.path
  return out
}

/** Candidate loose videos for one song (best first). */
export function videosForSong(songAbs: string): VideoLibRow[] {
  return listVideos().filter((v) => v.match?.abs === songAbs)
}

export function releaseVideo(path: string): void {
  closeVideoStreams(path)
}

export function videoLastScan(): number | null {
  const v = getSetting('videoLastScan')
  return v ? Number(v) : null
}
