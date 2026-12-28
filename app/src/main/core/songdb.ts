// Song database: a SQLite index of every song folder in Songs and the extra
// folders. The first scan reads every folder; later scans only re-read folders
// whose song.ini, chart or folder listing changed, so they take seconds.
//
// On top of song.ini metadata it records things the folder browser doesn't
// show: background video and its type, video_start_time, the chart hashes
// (SHA1 for YARG playlists, MD5 for Clone Hero setlists), stems and art.

import { app } from 'electron'
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'crypto'
import { existsSync, promises as fsp } from 'fs'
import { basename, join } from 'path'
import { chartContent, midContent } from './chartlevels'
import { findSongFolders } from './library'
import { extraFolders, songsRoot, toRel } from './roots'
import { stripRichTags } from './songmeta'
import type { SongDbRow, SongDbScanResult } from '../../shared/types'

const VIDEO_EXT = ['.mp4', '.webm', '.mkv', '.avi', '.mov', '.m4v']
// Replaced videos the sync tool keeps (see delaysync.ts); YARG doesn't play them.
const PREVIOUS_VIDEO = /^video\.previous(-\d+)?\.[^.]+$/i
const AUDIO_EXT = ['.ogg', '.opus', '.mp3', '.wav', '.flac', '.m4a', '.mogg']
const STEM_NAMES = ['guitar', 'bass', 'rhythm', 'drums', 'drums_1', 'drums_2', 'drums_3', 'drums_4', 'keys', 'vocals', 'vocals_1', 'vocals_2', 'crowd']
const ART_NAMES = ['album.png', 'album.jpg', 'album.jpeg']

const SCHEMA_VERSION = 3

let db: Database.Database | null = null

export function songDb(): Database.Database {
  if (db) return db
  const d = new Database(join(app.getPath('userData'), 'library.db'))
  d.pragma('journal_mode = WAL')
  d.pragma('synchronous = NORMAL')
  d.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`)
  const ver = Number((d.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get() as { value?: string } | undefined)?.value ?? 0)
  if (ver !== SCHEMA_VERSION) {
    d.exec(`DROP TABLE IF EXISTS songs`)
    d.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)`).run(String(SCHEMA_VERSION))
  }
  // Songs whose delay was set by auto-detect (kept apart from `songs`, which is rebuilt on schema changes).
  d.exec(`CREATE TABLE IF NOT EXISTS autosynced (abs TEXT PRIMARY KEY, at INTEGER, ms INTEGER)`)
  try {
    d.exec(`ALTER TABLE autosynced ADD COLUMN how TEXT`) // 'auto' | 'manual'; older rows were all auto
  } catch {
    /* already there */
  }
  d.exec(`CREATE TABLE IF NOT EXISTS songs (
    abs TEXT PRIMARY KEY,
    rel TEXT NOT NULL,
    folder TEXT NOT NULL,
    sig TEXT NOT NULL,
    title TEXT, artist TEXT, album TEXT, genre TEXT, charter TEXT,
    year INTEGER, length_s INTEGER,
    diff_guitar INTEGER, diff_bass INTEGER, diff_drums INTEGER, diff_vocals INTEGER, diff_keys INTEGER,
    has_ini INTEGER, chart_file TEXT, chart_sha1 TEXT, chart_md5 TEXT,
    video_file TEXT, video_count INTEGER, has_venue INTEGER, video_start_time INTEGER,
    stems INTEGER, has_art INTEGER, audio_count INTEGER,
    added_ms INTEGER, scanned_ms INTEGER
  )`)
  try {
    // Instruments with real notes, "gbdkv" (see chartlevels.ts); NULL = not read yet.
    d.exec(`ALTER TABLE songs ADD COLUMN insts TEXT`)
  } catch {
    /* already there */
  }
  // Once: re-read folders indexed when kept old videos still counted as the song's.
  if (!d.prepare(`SELECT 1 FROM meta WHERE key = 'previousVideoFix'`).get()) {
    d.exec(`UPDATE songs SET sig = '' WHERE video_count > 1 OR video_file LIKE 'video.previous%'`)
    d.exec(`INSERT INTO meta (key, value) VALUES ('previousVideoFix', '1')`)
  }
  db = d
  return d
}

export function getSetting(key: string): string | null {
  const r = songDb().prepare(`SELECT value FROM meta WHERE key = ?`).get(`set:${key}`) as { value: string } | undefined
  return r?.value ?? null
}
export function setSetting(key: string, value: string): void {
  songDb().prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`).run(`set:${key}`, value)
}

// ── Reading one folder ─────────────────────────────────────────────────────

interface FolderFacts {
  names: string[]
  sig: string
  iniName?: string
  chartName?: string
  dirMtime: number
}

/** Cheap check: folder listing + mtimes of song.ini and the chart. */
async function folderFacts(abs: string): Promise<FolderFacts | null> {
  let names: string[]
  let dirSt
  try {
    ;[names, dirSt] = await Promise.all([fsp.readdir(abs), fsp.stat(abs)])
  } catch {
    return null
  }
  const lower = new Map(names.map((n) => [n.toLowerCase(), n]))
  const iniName = lower.get('song.ini')
  const chartName = pickChart(names, lower)
  const parts = [String(dirSt.mtimeMs), String(names.length)]
  for (const n of [iniName, chartName]) {
    if (!n) continue
    try {
      const st = await fsp.stat(join(abs, n))
      parts.push(`${n}:${st.mtimeMs}:${st.size}`)
    } catch {
      /* gone mid-scan */
    }
  }
  return { names, sig: parts.join('|'), iniName, chartName, dirMtime: dirSt.mtimeMs }
}

/** Same order as your Yarg Song Hash script: notes.chart, any .chart, notes.mid, any .mid/.midi. */
function pickChart(names: string[], lower: Map<string, string>): string | undefined {
  return (
    lower.get('notes.chart') ??
    names.find((n) => n.toLowerCase().endsWith('.chart')) ??
    lower.get('notes.mid') ??
    names.find((n) => /\.midi?$/i.test(n))
  )
}

function iniValue(txt: string, key: string): string | undefined {
  return new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'im').exec(txt)?.[1]?.trim()
}
function iniInt(txt: string, key: string): number | null {
  const v = iniValue(txt, key)
  if (v === undefined) return null
  const n = parseInt(v, 10)
  return Number.isFinite(n) ? n : null
}
function diff(txt: string, ...keys: string[]): number | null {
  for (const k of keys) {
    const n = iniInt(txt, k)
    if (n !== null) return n > 0 ? Math.min(n, 6) : null
  }
  return null
}

/** song.ini often gets this wrong, so it comes from the notes themselves. */
function instsIn(buf: Buffer, name: string): string {
  try {
    return (/\.chart$/i.test(name) ? chartContent(buf.toString('utf-8')) : midContent(buf)).insts
  } catch {
    return ''
  }
}

let filling: Promise<void> | null = null
const unreadable = new Set<string>()

/**
 * Reads the instruments of songs that were indexed before the app recorded
 * them. Quick when there is nothing to do; songs on an unplugged drive are
 * tried again the next time the app runs.
 */
export function fillInstruments(): Promise<void> {
  if (filling) return filling
  filling = (async () => {
    const d = songDb()
    const todo = (d.prepare(`SELECT abs, chart_file AS f FROM songs WHERE insts IS NULL AND chart_file IS NOT NULL`).all() as { abs: string; f: string }[]).filter(
      (r) => !unreadable.has(r.abs)
    )
    const set = d.prepare(`UPDATE songs SET insts = ? WHERE abs = ?`)
    let out: [string, string][] = []
    const flush = (): void => {
      const rows = out
      out = []
      d.transaction(() => rows.forEach((r) => set.run(...r)))()
    }
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let r = todo.pop(); r; r = todo.pop()) {
          try {
            out.push([instsIn(await fsp.readFile(join(r.abs, r.f)), r.f), r.abs])
            if (out.length >= 200) flush()
          } catch {
            unreadable.add(r.abs)
          }
        }
      })
    )
    flush()
  })().finally(() => {
    filling = null
  })
  return filling
}

async function readFolder(abs: string, f: FolderFacts, prevAdded: number | null): Promise<Record<string, unknown>> {
  let txt = ''
  if (f.iniName) {
    try {
      txt = await fsp.readFile(join(abs, f.iniName), 'utf-8')
    } catch {
      /* unreadable */
    }
  }
  let sha1: string | null = null
  let md5: string | null = null
  let hasVenue = 0
  let insts: string | null = null
  if (f.chartName) {
    try {
      const buf = await fsp.readFile(join(abs, f.chartName))
      sha1 = createHash('sha1').update(buf).digest('hex').toUpperCase()
      md5 = createHash('md5').update(buf).digest('hex').toUpperCase()
      hasVenue = midiHasTrack(buf, 'VENUE') ? 1 : 0
      insts = instsIn(buf, f.chartName)
    } catch {
      /* unreadable */
    }
  }
  const lowerNames = f.names.map((n) => n.toLowerCase())
  const ext = (n: string): string => n.slice(n.lastIndexOf('.'))
  // Prefer a file called video.* (what your delay tool writes), else any video.
  const videos = f.names.filter((n) => VIDEO_EXT.includes(ext(n.toLowerCase())) && !PREVIOUS_VIDEO.test(n))
  const video = videos.find((n) => n.toLowerCase().startsWith('video.')) ?? videos[0] ?? null
  const audio = f.names.filter((n) => AUDIO_EXT.includes(ext(n.toLowerCase())))
  const stems = audio.some((n) => STEM_NAMES.includes(n.toLowerCase().replace(/\.[^.]+$/, '')))
  const year = parseInt(iniValue(txt, 'year') ?? '', 10)
  const lenMs = iniInt(txt, 'song_length')
  const folder = basename(abs)
  // Title/artist from "Artist - Title" folder name when song.ini lacks them.
  const dash = folder.indexOf(' - ')
  return {
    abs,
    rel: toRel(abs),
    folder,
    sig: f.sig,
    title: iniValue(txt, 'name') || (dash >= 0 ? folder.slice(dash + 3) : folder),
    artist: iniValue(txt, 'artist') || (dash >= 0 ? folder.slice(0, dash) : ''),
    album: iniValue(txt, 'album') ?? '',
    genre: iniValue(txt, 'genre') ?? '',
    charter: iniValue(txt, 'charter') ?? iniValue(txt, 'frets') ?? '',
    year: Number.isFinite(year) ? year : null,
    length_s: lenMs && lenMs > 0 ? Math.round(lenMs / 1000) : null,
    diff_guitar: diff(txt, 'diff_guitar'),
    diff_bass: diff(txt, 'diff_bass'),
    diff_drums: diff(txt, 'diff_drums', 'diff_drums_real'),
    diff_vocals: diff(txt, 'diff_vocals'),
    diff_keys: diff(txt, 'diff_keys', 'diff_keys_real'),
    has_ini: f.iniName ? 1 : 0,
    chart_file: f.chartName ?? null,
    chart_sha1: sha1,
    chart_md5: md5,
    video_file: video,
    video_count: videos.length,
    has_venue: hasVenue,
    insts,
    video_start_time: iniInt(txt, 'video_start_time'),
    stems: stems ? 1 : 0,
    has_art: ART_NAMES.some((n) => lowerNames.includes(n)) ? 1 : 0,
    audio_count: audio.length,
    added_ms: prevAdded ?? Math.round(f.dirMtime),
    scanned_ms: Date.now()
  }
}

/** Does this .mid have a track with the given name (e.g. the charted VENUE track)? */
export function midiHasTrack(buf: Buffer, name: string): boolean {
  if (buf.length < 14 || buf.toString('latin1', 0, 4) !== 'MThd') return false
  let p = 8 + buf.readUInt32BE(4)
  while (p + 8 <= buf.length) {
    const type = buf.toString('latin1', p, p + 4)
    const len = buf.readUInt32BE(p + 4)
    if (type === 'MTrk') {
      // The track name is the first meta event: delta time, FF 03, length, text.
      let q = p + 8
      while (q < p + 8 + len && buf[q] & 0x80) q++ // variable-length delta
      q++
      if (buf[q] === 0xff && buf[q + 1] === 0x03) {
        const n = buf[q + 2]
        if (buf.toString('latin1', q + 3, q + 3 + n).trim().toUpperCase() === name) return true
      }
    }
    p += 8 + len
  }
  return false
}

const COLS = [
  'abs', 'rel', 'folder', 'sig', 'title', 'artist', 'album', 'genre', 'charter', 'year', 'length_s',
  'diff_guitar', 'diff_bass', 'diff_drums', 'diff_vocals', 'diff_keys', 'has_ini', 'chart_file',
  'chart_sha1', 'chart_md5', 'video_file', 'video_count', 'has_venue', 'video_start_time', 'stems', 'has_art', 'audio_count',
  'added_ms', 'scanned_ms', 'insts'
]

function upsert(rows: Record<string, unknown>[]): void {
  if (!rows.length) return
  const d = songDb()
  const stmt = d.prepare(`INSERT OR REPLACE INTO songs (${COLS.join(',')}) VALUES (${COLS.map((c) => '@' + c).join(',')})`)
  d.transaction((rs: Record<string, unknown>[]) => rs.forEach((r) => stmt.run(r)))(rows)
}

// ── Scanning ───────────────────────────────────────────────────────────────

let scanning: Promise<SongDbScanResult> | null = null

/**
 * Scan all library roots. `full` re-reads every folder (otherwise unchanged
 * ones are skipped). `onProgress` gets (done, total) every few folders.
 */
const FRESH_MS = 10 * 60 * 1000
let lastFinished = 0
let lastTotal = 0

export function scanLibrary(full: boolean, onProgress?: (done: number, total: number) => void, force = false): Promise<SongDbScanResult> {
  if (scanning) return scanning
  // Opening a view shouldn't walk every folder again right after a scan. Our own
  // changes (moves, saves) refresh just their folders; Rescan forces a full look.
  if (!full && !force && Date.now() - lastFinished < FRESH_MS) {
    return Promise.resolve({ total: lastTotal, added: 0, updated: 0, removed: 0, ms: 0, skipped: true })
  }
  scanning = (async () => {
    const started = Date.now()
    const roots = [songsRoot(), ...extraFolders().map((f) => f.path)]
    // findSongFolders is synchronous; let the UI breathe between roots.
    const folders: string[] = []
    for (const r of roots) {
      await new Promise((res) => setImmediate(res))
      try {
        folders.push(...findSongFolders(r))
      } catch {
        /* root missing */
      }
    }
    const d = songDb()
    const known = new Map(
      (d.prepare(`SELECT abs, sig, added_ms FROM songs`).all() as { abs: string; sig: string; added_ms: number }[]).map((r) => [r.abs, r])
    )
    let added = 0
    let updated = 0
    let done = 0
    let batch: Record<string, unknown>[] = []
    const seen = new Set<string>()
    const work = async (abs: string): Promise<void> => {
      seen.add(abs)
      const facts = await folderFacts(abs)
      if (facts) {
        const prev = known.get(abs)
        if (full || !prev || prev.sig !== facts.sig) {
          try {
            batch.push(await readFolder(abs, facts, prev?.added_ms ?? null))
            if (prev) updated++
            else added++
          } catch {
            /* outside roots or unreadable */
          }
        }
      }
      done++
      if (batch.length >= 200) {
        upsert(batch)
        batch = []
      }
    }
    // A few folders at a time keeps disk reads busy without flooding.
    const queue = folders.slice()
    const workers = Array.from({ length: 8 }, async () => {
      while (queue.length) {
        await work(queue.shift() as string)
        if (done % 50 === 0) onProgress?.(done, folders.length)
      }
    })
    await Promise.all(workers)
    upsert(batch)
    onProgress?.(folders.length, folders.length)
    // Forget folders that are gone (deleted, moved, or a root was removed).
    // A root that can't be reached right now (drive unplugged, share offline)
    // must not wipe its songs from the database.
    const offline = roots.filter((r) => !existsSync(r)).map((r) => r.toLowerCase().replace(/[\\/]+$/, ''))
    const gone = [...known.keys()].filter((a) => {
      if (seen.has(a)) return false
      const l = a.toLowerCase()
      return !offline.some((r) => l === r || l.startsWith(r + '\\') || l.startsWith(r + '/'))
    })
    if (gone.length) {
      const del = d.prepare(`DELETE FROM songs WHERE abs = ?`)
      d.transaction((as: string[]) => as.forEach((a) => del.run(a)))(gone)
    }
    setSetting('lastScan', String(Date.now()))
    lastFinished = Date.now()
    lastTotal = folders.length
    return { total: folders.length, added, updated, removed: gone.length, ms: Date.now() - started }
  })().finally(() => {
    scanning = null
  })
  return scanning
}

/** Re-read single folders right away (after the video tool closes, etc.). */
export async function rescanFolders(absList: string[]): Promise<void> {
  const d = songDb()
  const rows: Record<string, unknown>[] = []
  for (const abs of absList) {
    const facts = await folderFacts(abs)
    const prev = d.prepare(`SELECT added_ms FROM songs WHERE abs = ?`).get(abs) as { added_ms: number } | undefined
    if (!facts) {
      d.prepare(`DELETE FROM songs WHERE abs = ?`).run(abs)
      continue
    }
    try {
      rows.push(await readFolder(abs, facts, prev?.added_ms ?? null))
    } catch {
      /* outside the library roots: leave the old row alone */
    }
  }
  upsert(rows)
}

export function allSongs(): SongDbRow[] {
  const rows = songDb()
    .prepare(
      `SELECT s.*, a.at AS sync_at, a.how AS sync_how FROM songs s LEFT JOIN autosynced a ON a.abs = s.abs ORDER BY s.artist COLLATE NOCASE, s.title COLLATE NOCASE`
    )
    .all() as Record<string, unknown>[]
  // Roots may have been removed or the Songs folder changed since the scan.
  return rows.map((r) => ({
    abs: r.abs as string,
    rel: r.rel as string,
    folder: r.folder as string,
    title: (r.title as string) ?? '',
    artist: (r.artist as string) ?? '',
    album: (r.album as string) ?? '',
    genre: (r.genre as string) ?? '',
    charter: (r.charter as string) ?? '',
    year: (r.year as number | null) ?? null,
    lengthSeconds: (r.length_s as number | null) ?? null,
    difficulties: {
      guitar: (r.diff_guitar as number | null) ?? undefined,
      bass: (r.diff_bass as number | null) ?? undefined,
      drums: (r.diff_drums as number | null) ?? undefined,
      vocals: (r.diff_vocals as number | null) ?? undefined,
      keys: (r.diff_keys as number | null) ?? undefined
    },
    hasIni: !!r.has_ini,
    chartFile: (r.chart_file as string | null) ?? null,
    chartSha1: (r.chart_sha1 as string | null) ?? null,
    videoFile: (r.video_file as string | null) ?? null,
    syncedMs: (r.sync_at as number | null) ?? null,
    syncedBy: r.sync_at ? (r.sync_how === 'manual' ? 'manual' : 'auto') : null,
    hasVenue: !!r.has_venue,
    videoCount: (r.video_count as number | null) ?? 0,
    videoStartTime: (r.video_start_time as number | null) ?? null,
    stems: !!r.stems,
    hasArt: !!r.has_art,
    audioCount: (r.audio_count as number) ?? 0,
    addedMs: (r.added_ms as number) ?? 0
  }))
}

/** Remember how a song's delay was set in this app (null forgets it). */
export function setSynced(abs: string, how: 'auto' | 'manual' | null, delayMs = 0): void {
  if (!how) songDb().prepare(`DELETE FROM autosynced WHERE abs = ?`).run(abs)
  else songDb().prepare(`INSERT OR REPLACE INTO autosynced (abs, at, ms, how) VALUES (?, ?, ?, ?)`).run(abs, Date.now(), delayMs, how)
}

/** Mark a song as checked by auto-detect, unless it already has a mark (a hand-set one stays). */
export function markVerified(abs: string, delayMs: number): void {
  songDb().prepare(`INSERT OR IGNORE INTO autosynced (abs, at, ms, how) VALUES (?, ?, ?, 'auto')`).run(abs, Date.now(), delayMs)
}

export function lastScanMs(): number | null {
  const v = getSetting('lastScan')
  return v ? Number(v) : null
}

// ── Exports ────────────────────────────────────────────────────────────────

/** Rows for the given folders, in the order given. */
function rowsFor(absList: string[]): SongDbRow[] {
  const all = new Map(allSongs().map((r) => [r.abs, r]))
  return absList.map((a) => all.get(a)).filter((r): r is SongDbRow => !!r)
}

/**
 * YARG playlist JSON, same format as your Yarg Song Hash script: uppercase
 * SHA1 of each song's chart file. Songs without a chart are skipped.
 */
export function buildYargPlaylist(absList: string[], name: string, author: string): { json: string; count: number; skipped: number } {
  const rows = rowsFor(absList)
  const hashes = [...new Set(rows.map((r) => r.chartSha1).filter((h): h is string => !!h))]
  const playlist = {
    Name: name,
    Author: author,
    Id: randomUUID(),
    SongHashes: hashes,
    Ephemeral: false,
    Count: hashes.length
  }
  return { json: JSON.stringify(playlist, null, 2), count: hashes.length, skipped: rows.length - hashes.length }
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** CSV of the given songs (or all), readable in Excel. */
export function buildCsv(absList: string[] | null): string {
  const rows = absList ? rowsFor(absList) : allSongs()
  const head = ['Artist', 'Title', 'Album', 'Genre', 'Year', 'Charter', 'Length', 'Guitar', 'Bass', 'Drums', 'Vocals', 'Keys', 'Video', 'Video start (ms)', 'Stems', 'Chart SHA1', 'Folder']
  const lines = [head.join(',')]
  for (const r of rows) {
    const len = r.lengthSeconds ? `${Math.floor(r.lengthSeconds / 60)}:${String(r.lengthSeconds % 60).padStart(2, '0')}` : ''
    lines.push(
      [
        stripRichTags(r.artist), stripRichTags(r.title), stripRichTags(r.album), r.genre, r.year, stripRichTags(r.charter), len,
        r.difficulties.guitar, r.difficulties.bass, r.difficulties.drums, r.difficulties.vocals, r.difficulties.keys,
        r.videoFile ?? '', r.videoStartTime ?? '', r.stems ? 'yes' : '', r.chartSha1 ?? '', r.abs
      ].map(csvCell).join(',')
    )
  }
  // BOM so Excel opens accented names correctly.
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}
