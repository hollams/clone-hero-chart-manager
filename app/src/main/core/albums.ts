// Album checker and wishlist (YARG additions): which songs of an album you have,
// which you could download, and a list of the ones you still want.
//
// Tracklists come from MusicBrainz and are kept in library.db, so an album is
// only looked up once. Everything else is worked out from the song database and
// the local chart catalog each time.

import { existsSync } from 'fs'
import type {
  AlbumCandidate,
  AlbumDetail,
  AlbumEdition,
  AlbumOpenResult,
  AlbumTrackRow,
  ChartHit,
  LibraryBadges,
  MyInstrument,
  OwnedAlbum,
  PartSong,
  SongResult,
  WishInput,
  WishKind,
  WishRow
} from '../../shared/types'
import {
  albumKey,
  albumName,
  artistMatches,
  artistNames,
  distinctEditions,
  groupKey,
  leadArtist,
  matchTracks,
  pickEdition,
  rankAlbums,
  SongIndex,
  titleKey,
  trackKey,
  type TrackMatch
} from './albummatch'
import { chartsByArtist } from './catalog'
import { getCatalogStatus } from './catalogsync'
import { albumEditions, editionTracks, findAlbums, searchAlbums, type MbTrack } from './musicbrainz'
import { getSetting, setSetting, songDb } from './songdb'
import { stripRichTags } from './songmeta'

const DAY = 86_400_000

let ready = false
function db(): ReturnType<typeof songDb> {
  const d = songDb()
  if (ready) return d
  // MusicBrainz answers, by request.
  d.exec(`CREATE TABLE IF NOT EXISTS mb_cache (key TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL)`)
  // Which MusicBrainz album one of your albums is (chosen by you or the app).
  d.exec(`CREATE TABLE IF NOT EXISTS album_pick (key TEXT PRIMARY KEY, group_id TEXT NOT NULL)`)
  // Albums that have been opened, with the edition in use.
  d.exec(`CREATE TABLE IF NOT EXISTS album_info (group_id TEXT PRIMARY KEY, json TEXT NOT NULL, edition_id TEXT NOT NULL)`)
  // "I have this" / "ignore this track".
  d.exec(`CREATE TABLE IF NOT EXISTS album_mark (group_id TEXT NOT NULL, track TEXT NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (group_id, track))`)
  d.exec(`CREATE TABLE IF NOT EXISTS wishlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artist TEXT NOT NULL, title TEXT NOT NULL, album TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
    known TEXT NOT NULL DEFAULT '[]',
    added_ms INTEGER NOT NULL, done_ms INTEGER, done_abs TEXT
  )`)
  try {
    d.exec(`ALTER TABLE wishlist ADD COLUMN part TEXT NOT NULL DEFAULT 'drums'`)
  } catch {
    /* already there */
  }
  ready = true
  return d
}

// ── Your instrument ────────────────────────────────────────────────────────

const LETTER: Record<MyInstrument, string> = { any: '', guitar: 'g', bass: 'b', drums: 'd', keys: 'k', vocals: 'v' }
const isInstrument = (v: unknown): v is MyInstrument => typeof v === 'string' && Object.keys(LETTER).includes(v)

export function myInstrument(): MyInstrument {
  const v = getSetting('myInstrument')
  return isInstrument(v) ? v : 'drums'
}
export function setMyInstrument(i: MyInstrument): void {
  if (isInstrument(i)) setSetting('myInstrument', i)
}

/** From the notes; song.ini only when the notes couldn't be read. */
function plays(s: Song, i: MyInstrument): boolean {
  if (i === 'any') return true
  return s.insts ? s.insts.includes(LETTER[i]) : s[i] !== null
}
/** Catalog charts list the difficulty of each part they have. */
function chartPlays(s: SongResult, i: MyInstrument): boolean {
  if (i === 'any') return true
  const d = s.difficulties
  const has = (...v: (number | null | undefined)[]): boolean => v.some((x) => x !== null && x !== undefined)
  if (i === 'guitar') return has(d.guitar, d.proGuitar, d.guitarghl)
  if (i === 'bass') return has(d.bass, d.proBass, d.bassghl)
  if (i === 'keys') return has(d.keys, d.proKeys)
  return has(d[i])
}

async function cached<T>(key: string, maxAge: number, load: () => Promise<T>): Promise<T> {
  const row = db().prepare(`SELECT json, at FROM mb_cache WHERE key = ?`).get(key) as { json: string; at: number } | undefined
  if (row && Date.now() - row.at < maxAge) return JSON.parse(row.json) as T
  try {
    const v = await load()
    // Nothing found is worth asking again next time.
    if (Array.isArray(v) && !v.length) return v
    db().prepare(`INSERT OR REPLACE INTO mb_cache (key, json, at) VALUES (?, ?, ?)`).run(key, JSON.stringify(v), Date.now())
    return v
  } catch (e) {
    // An old answer beats none when offline.
    if (row) return JSON.parse(row.json) as T
    throw e
  }
}

const editionsOf = (groupId: string): Promise<AlbumEdition[]> => cached(`editions:${groupId}`, 30 * DAY, () => albumEditions(groupId))
const tracksOf = (releaseId: string): Promise<MbTrack[]> => cached(`tracks:${releaseId}`, 365 * DAY, () => editionTracks(releaseId))
function tracksIfKnown(releaseId: string): MbTrack[] | null {
  const r = db().prepare(`SELECT json FROM mb_cache WHERE key = ?`).get(`tracks:${releaseId}`) as { json: string } | undefined
  return r ? (JSON.parse(r.json) as MbTrack[]) : null
}

// ── Your songs ─────────────────────────────────────────────────────────────

interface Song {
  abs: string
  title: string
  artist: string
  album: string
  year: number | null
  sha1: string | null
  charter: string | null
  /** Instruments with notes ("gbdkv"); empty or null = couldn't tell. */
  insts: string | null
  guitar: number | null
  bass: number | null
  drums: number | null
  keys: number | null
  vocals: number | null
}

function songs(): Song[] {
  const rows = db()
    .prepare(
      `SELECT abs, title, artist, album, year, chart_sha1 AS sha1, charter, insts, diff_guitar AS guitar, diff_bass AS bass,
        diff_drums AS drums, diff_keys AS keys, diff_vocals AS vocals FROM songs`
    )
    .all() as Song[]
  return rows.map((r) => ({
    ...r,
    title: stripRichTags(r.title ?? ''),
    artist: stripRichTags(r.artist ?? ''),
    album: stripRichTags(r.album ?? '')
  }))
}

// ── Checking one album ─────────────────────────────────────────────────────

type Info = Pick<AlbumCandidate, 'id' | 'title' | 'artist' | 'year' | 'kinds'>

const infoOf = (groupId: string): { info: Info; editionId: string } | null => {
  const r = db().prepare(`SELECT json, edition_id FROM album_info WHERE group_id = ?`).get(groupId) as { json: string; edition_id: string } | undefined
  return r ? { info: JSON.parse(r.json) as Info, editionId: r.edition_id } : null
}

const marksOf = (groupId: string): Map<string, 'have' | 'ignore'> =>
  new Map(
    (db().prepare(`SELECT track, mark FROM album_mark WHERE group_id = ?`).all(groupId) as { track: string; mark: 'have' | 'ignore' }[]).map((r) => [r.track, r.mark])
  )

const NOT_A_SONG = /^\[?(untitled|silence|data track|blank|no audio|unknown)\]?$/i

function check(info: Info, tracks: MbTrack[], index: SongIndex<Song>, inst: MyInstrument): { track: MbTrack; key: string; status: AlbumTrackRow['status']; mark: AlbumTrackRow['mark']; match: TrackMatch<Song> | null }[] {
  const marks = marksOf(info.id)
  const album = { artist: info.artist, title: info.title, live: info.kinds.includes('Live') }
  const found = matchTracks(album, tracks, index, (s) => plays(s, inst))
  return tracks.map((track, i) => {
    const key = trackKey(track.title)
    const mark = marks.get(key) ?? null
    const match = found[i]
    const status =
      mark === 'ignore' ? 'ignored'
      : mark === 'have' ? 'have'
      : match && !plays(match.song, inst) ? 'nopart'
      : match ? (match.sameAlbum && !match.variant ? 'have' : 'other')
      : NOT_A_SONG.test(track.title.trim()) ? 'ignored'
      : 'missing'
    return { track, key, status, mark, match }
  })
}

/** Every album you have songs from, most songs first. */
export function listAlbums(): OwnedAlbum[] {
  const inst = myInstrument()
  const all = songs()
  const groups = new Map<string, { names: Map<string, number>; artists: Map<string, number>; years: Map<number, number>; titles: Set<string> }>()
  const bump = <K>(m: Map<K, number>, k: K): void => void m.set(k, (m.get(k) ?? 0) + 1)
  for (const s of all) {
    if (!s.album || !s.artist) continue
    const k = groupKey(s.artist, s.album)
    let g = groups.get(k)
    if (!g) groups.set(k, (g = { names: new Map(), artists: new Map(), years: new Map(), titles: new Set() }))
    bump(g.names, albumName(s.album))
    bump(g.artists, leadArtist(s.artist))
    if (s.year) bump(g.years, s.year)
    if (plays(s, inst)) g.titles.add(titleKey(s.title).full)
  }
  const most = <K>(m: Map<K, number>): K | undefined => [...m].sort((a, b) => b[1] - a[1])[0]?.[0]
  const picks = db().prepare(`SELECT key, group_id FROM album_pick`).all() as { key: string; group_id: string }[]
  const index = picks.length ? new SongIndex(all) : null
  const checked = new Map<string, OwnedAlbum['checked']>()
  for (const p of picks) {
    const i = groups.has(p.key) ? infoOf(p.group_id) : null
    const tracks = i && tracksIfKnown(i.editionId)
    if (!i || !tracks || !index) continue
    const rows = check(i.info, tracks, index, inst).filter((r) => r.status !== 'ignored')
    checked.set(p.key, {
      have: rows.filter((r) => r.status === 'have' || r.status === 'other').length,
      noPart: rows.filter((r) => r.status === 'nopart').length,
      other: rows.filter((r) => r.status === 'other').length,
      total: rows.length
    })
  }
  return [...groups]
    .map(([key, g]) => ({
      key,
      artist: most(g.artists) ?? '',
      album: most(g.names) ?? '',
      year: most(g.years) ?? null,
      songs: g.titles.size,
      checked: checked.get(key) ?? null
    }))
    .sort((a, b) => b.songs - a.songs || a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album))
}

const catalogReady = (): boolean => {
  const s = getCatalogStatus().sources
  return s.rv.ready || s.en.ready
}

/** For the Tools menu. Uses the list itself, so songs that have arrived are ticked off first. */
export function libraryBadges(): LibraryBadges {
  return { part: myInstrument(), wishesReady: listWishes().rows.filter((r) => r.doneMs === null && r.charts.some((c) => c.plays)).length }
}

const plainName = (s: string | null): string => stripRichTags(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Songs you only have without your instrument, with the charts that do have it. */
export async function songsWithoutPart(): Promise<{ rows: PartSong[]; catalogReady: boolean }> {
  const inst = myInstrument()
  const ready = catalogReady()
  if (inst === 'any') return { rows: [], catalogReady: ready }
  const all = songs()
  const good = new SongIndex(all.filter((s) => plays(s, inst)))
  const seen = new Set<string>()
  const mine = all.filter((s) => {
    if (!s.title || !s.artist || plays(s, inst)) return false
    const want = titleKey(s.title)
    if (good.find(want).some(({ song, key }) => key.variant === want.variant && artistMatches(song.artist, s.artist))) return false
    // Two copies without the part are still one song to find.
    const k = `${plainName(s.artist)}|${trackKey(s.title)}`
    return !seen.has(k) && !!seen.add(k)
  })
  const wishes = db().prepare(`SELECT id, artist, title FROM wishlist WHERE done_ms IS NULL`).all() as { id: number; artist: string; title: string }[]
  // By artist, a few at a time, so the app stays responsive when there are thousands.
  const byArtist = new Map<string, Song[]>()
  for (const s of mine) {
    const k = plainName(s.artist)
    byArtist.set(k, [...(byArtist.get(k) ?? []), s])
  }
  const groups = [...byArtist.values()]
  const rows: PartSong[] = []
  for (let i = 0; i < groups.length; i += 25) {
    const part = groups.slice(i, i + 25).flat()
    const { index } = chartIndex([...new Set(part.map((s) => s.artist))])
    for (const s of part) {
      const hits = chartsOf(index, s.artist, s.title, inst)
      const fit = hits.filter((c) => c.plays && !c.variant)
      const own = plainName(s.charter)
      const others = fit.filter((c) => !own || plainName(c.song.charter) !== own)
      rows.push({
        abs: s.abs,
        title: s.title,
        artist: s.artist,
        album: s.album,
        charts: (others.length ? others : fit).slice(0, 30),
        otherCharts: hits.length > 0,
        sameCharter: fit.length > 0 && !others.length,
        wishId: wishes.find((w) => trackKey(w.title) === trackKey(s.title) && artistMatches(w.artist, s.artist))?.id ?? null
      })
    }
    await new Promise((r) => setImmediate(r))
  }
  rows.sort((a, b) => a.artist.localeCompare(b.artist, undefined, { sensitivity: 'base' }) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
  return { rows, catalogReady: ready }
}

type Chart = { title: string; artist: string; album: string; song: SongResult }

function chartIndex(artists: string[]): { index: SongIndex<Chart>; ready: boolean } {
  let list: SongResult[] = []
  let ok = catalogReady()
  if (ok) {
    try {
      list = chartsByArtist(artists.flatMap(artistNames))
    } catch {
      ok = false
    }
  }
  return {
    ready: ok,
    index: new SongIndex(
      list.map((s) => ({ title: stripRichTags(s.title), artist: stripRichTags(s.artist), album: stripRichTags(s.album ?? ''), song: s }))
    )
  }
}

/** Charts of one song: ones with your instrument first, then the wanted version; live and other takes labelled. */
function chartsOf(index: SongIndex<Chart>, artist: string, title: string, inst: MyInstrument, live = false): ChartHit[] {
  const want = titleKey(title)
  return index
    .findTitle(title)
    .filter(({ song }) => artistMatches(song.artist, artist))
    .map(({ song, key }) => ({ song: song.song, plays: chartPlays(song.song, inst), variant: key.variant === want.variant || (live && key.variant === 'live') ? '' : key.variant || 'studio' }))
    .sort((a, b) => Number(b.plays) - Number(a.plays) || (a.variant ? 1 : 0) - (b.variant ? 1 : 0) || (b.song.downloads ?? 0) - (a.song.downloads ?? 0))
}

async function detail(info: Info, editionId: string | null, key: string | null): Promise<AlbumDetail> {
  const editions = await editionsOf(info.id)
  const edition = editions.find((e) => e.id === editionId) ?? pickEdition(editions)
  if (!edition) throw new Error('MusicBrainz has no tracklist for this album. Try "Change album".')
  const tracks = await tracksOf(edition.id)
  // Saved only once everything has loaded, so a failed lookup leaves the old choice alone.
  const d = db()
  d.prepare(`INSERT OR REPLACE INTO album_info (group_id, json, edition_id) VALUES (?, ?, ?)`).run(info.id, JSON.stringify(info), edition.id)
  if (key) d.prepare(`INSERT OR REPLACE INTO album_pick (key, group_id) VALUES (?, ?)`).run(key, info.id)
  return build(info, edition.id, editions, tracks, key)
}

function build(info: Info, editionId: string, editions: AlbumEdition[], tracks: MbTrack[], key: string | null): AlbumDetail {
  const live = info.kinds.includes('Live')
  const inst = myInstrument()
  const rows = check(info, tracks, new SongIndex(songs()), inst)
  const artists = [...new Set([info.artist, ...tracks.map((t) => t.artist).filter(Boolean)])]
  const charts = chartIndex(artists)
  const wishes = db().prepare(`SELECT id, artist, title FROM wishlist WHERE done_ms IS NULL`).all() as { id: number; artist: string; title: string }[]
  return {
    key,
    id: info.id,
    title: info.title,
    artist: info.artist,
    year: info.year,
    kinds: info.kinds,
    editionId,
    editions: distinctEditions(editions, editionId),
    instrument: inst,
    catalogReady: charts.ready,
    tracks: rows.map(({ track, key: k, status, mark, match }) => {
      const artist = track.artist || info.artist
      return {
        key: k,
        disc: track.disc,
        n: track.n,
        title: track.title,
        artist: track.artist,
        lengthSeconds: track.lengthSeconds,
        status,
        mark,
        song: match ? { abs: match.song.abs, title: match.song.title, album: match.song.album, variant: match.variant } : null,
        charts: chartsOf(charts.index, artist, track.title, inst, live).slice(0, 30),
        wishId: wishes.find((w) => trackKey(w.title) === k && artistMatches(w.artist, artist))?.id ?? null
      }
    })
  }
}

/** Open one of your albums, looking it up the first time. */
export async function openAlbum(key: string): Promise<AlbumOpenResult> {
  const pick = db().prepare(`SELECT group_id FROM album_pick WHERE key = ?`).get(key) as { group_id: string } | undefined
  const known = pick && infoOf(pick.group_id)
  if (known) return { detail: await detail(known.info, known.editionId, key), candidates: [] }
  const mine = listAlbums().find((a) => a.key === key)
  if (!mine) throw new Error('This album is no longer in your library')
  const { list, sure } = rankAlbums(await candidatesFor(mine), mine)
  if (!sure) return { detail: null, candidates: list }
  return { detail: await openCandidate(list[0], key), candidates: [] }
}

function candidatesFor(a: { artist: string; album: string }): Promise<AlbumCandidate[]> {
  return cached(`find:${groupKey(a.artist, a.album)}`, 30 * DAY, () => findAlbums(a.artist, a.album))
}

/** The choices for "Change album". */
export async function albumChoices(key: string): Promise<AlbumCandidate[]> {
  const mine = listAlbums().find((a) => a.key === key)
  return mine ? rankAlbums(await candidatesFor(mine), mine).list : []
}

export function searchAnyAlbum(text: string): Promise<AlbumCandidate[]> {
  const q = text.trim()
  return q ? cached(`search:${q.toLowerCase()}`, 30 * DAY, () => searchAlbums(q)) : Promise.resolve([])
}

/** Open an album picked from a list; `key` ties it to one of your albums. */
export function openCandidate(c: AlbumCandidate, key: string | null): Promise<AlbumDetail> {
  const own = key ?? ownKeyFor(c)
  const info: Info = { id: c.id, title: c.title, artist: c.artist, year: c.year, kinds: c.kinds }
  return detail(info, infoOf(c.id)?.editionId ?? null, own)
}

/** One of your albums with the same name and artist that isn't tied to another album yet. */
function ownKeyFor(c: AlbumCandidate): string | null {
  const k = groupKey(c.artist, c.title)
  const hit = listAlbums().find((a) => a.key === k || (albumKey(a.album) === albumKey(c.title) && artistMatches(a.artist, c.artist)))
  if (!hit) return null
  const pick = db().prepare(`SELECT group_id FROM album_pick WHERE key = ?`).get(hit.key) as { group_id: string } | undefined
  return !pick || pick.group_id === c.id ? hit.key : null
}

export async function setEdition(groupId: string, releaseId: string, key: string | null): Promise<AlbumDetail> {
  const k = infoOf(groupId)
  if (!k) throw new Error('Open the album first')
  return detail(k.info, releaseId, key)
}

/** The same album again from what is saved, after your songs or marks changed. */
export function refreshAlbum(groupId: string, key: string | null): AlbumDetail | null {
  const k = infoOf(groupId)
  const tracks = k && tracksIfKnown(k.editionId)
  const ed = db().prepare(`SELECT json FROM mb_cache WHERE key = ?`).get(`editions:${groupId}`) as { json: string } | undefined
  return k && tracks && ed ? build(k.info, k.editionId, JSON.parse(ed.json) as AlbumEdition[], tracks, key) : null
}

export function markTrack(groupId: string, track: string, mark: 'have' | 'ignore' | null): void {
  if (mark) db().prepare(`INSERT OR REPLACE INTO album_mark (group_id, track, mark) VALUES (?, ?, ?)`).run(groupId, track, mark)
  else db().prepare(`DELETE FROM album_mark WHERE group_id = ? AND track = ?`).run(groupId, track)
}

// ── Wishlist ───────────────────────────────────────────────────────────────

interface WishDb {
  id: number
  artist: string
  title: string
  album: string
  kind: WishKind
  notes: string
  known: string
  part: string
  added_ms: number
  done_ms: number | null
  done_abs: string | null
}

/** The chart itself, so moving or renaming a folder doesn't look like a new song. */
const idOf = (s: Song): string => s.sha1 || s.abs

const partOf = (w: { part: string }): MyInstrument => (isInstrument(w.part) ? w.part : 'any')

/** Your songs that fulfil a wish: same song, same kind of version, with the part you want. */
function owned(w: { artist: string; title: string; part: string }, index: SongIndex<Song>): Song[] {
  const want = titleKey(w.title)
  return index
    .find(want)
    .filter(({ song, key }) => key.variant === want.variant && plays(song, partOf(w)) && artistMatches(song.artist, w.artist))
    .map((e) => e.song)
}

/**
 * Adds songs, skipping ones already on the list. What you own at this moment is
 * remembered: wishing for the album version of a song you have from elsewhere
 * must not tick itself off straight away.
 */
export function addWishes(items: WishInput[]): number {
  const d = db()
  const index = new SongIndex(songs())
  const part = myInstrument()
  const open = d.prepare(`SELECT artist, title FROM wishlist WHERE done_ms IS NULL`).all() as { artist: string; title: string }[]
  const ins = d.prepare(`INSERT INTO wishlist (artist, title, album, kind, known, added_ms, part) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  let n = 0
  d.transaction(() => {
    for (const i of items) {
      const title = i.title.trim()
      const artist = i.artist.trim()
      if (!title || !artist) continue
      if (open.some((o) => trackKey(o.title) === trackKey(title) && artistMatches(o.artist, artist))) continue
      ins.run(artist, title, i.album.trim(), i.kind === 'make' ? 'make' : 'find', JSON.stringify(owned({ artist, title, part }, index).map(idOf)), Date.now(), part)
      open.push({ artist, title })
      n++
    }
  })()
  return n
}

/** The list, after ticking off songs that have turned up in your library. */
export function listWishes(): { rows: WishRow[]; catalogReady: boolean } {
  const d = db()
  const rows = d.prepare(`SELECT * FROM wishlist ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, id`).all() as WishDb[]
  const open = rows.filter((r) => r.done_ms === null)
  if (open.length) {
    const index = new SongIndex(songs())
    const tick = d.prepare(`UPDATE wishlist SET done_ms = ?, done_abs = ? WHERE id = ?`)
    for (const r of open) {
      const known = new Set(JSON.parse(r.known) as string[])
      const hit = owned(r, index).find((s) => !known.has(idOf(s)) && !known.has(s.abs))
      if (!hit) continue
      r.done_ms = Date.now()
      r.done_abs = hit.abs
      tick.run(r.done_ms, r.done_abs, r.id)
    }
  }
  const charts = chartIndex([...new Set(rows.filter((r) => r.done_ms === null).map((r) => r.artist))])
  return {
    catalogReady: charts.ready,
    rows: rows.map((r) => ({
      id: r.id,
      artist: r.artist,
      title: r.title,
      album: r.album,
      kind: r.kind,
      notes: r.notes,
      addedMs: r.added_ms,
      doneMs: r.done_ms,
      doneAbs: r.done_abs && existsSync(r.done_abs) ? r.done_abs : null,
      part: partOf(r),
      charts: r.done_ms === null ? chartsOf(charts.index, r.artist, r.title, partOf(r)).slice(0, 30) : []
    }))
  }
}

export function updateWish(id: number, patch: { kind?: WishKind; notes?: string; done?: boolean }): void {
  const d = db()
  if (patch.kind) d.prepare(`UPDATE wishlist SET kind = ? WHERE id = ?`).run(patch.kind === 'make' ? 'make' : 'find', id)
  if (typeof patch.notes === 'string') d.prepare(`UPDATE wishlist SET notes = ? WHERE id = ?`).run(patch.notes.slice(0, 2000), id)
  if (patch.done === true) d.prepare(`UPDATE wishlist SET done_ms = ?, done_abs = NULL WHERE id = ?`).run(Date.now(), id)
  if (patch.done === false) {
    // Put back: whatever you own now evidently isn't it.
    const r = d.prepare(`SELECT artist, title, part FROM wishlist WHERE id = ?`).get(id) as { artist: string; title: string; part: string } | undefined
    if (!r) return
    const known = owned(r, new SongIndex(songs())).map(idOf)
    d.prepare(`UPDATE wishlist SET done_ms = NULL, done_abs = NULL, known = ? WHERE id = ?`).run(JSON.stringify(known), id)
  }
}

export function removeWishes(ids: number[]): void {
  const d = db()
  const del = d.prepare(`DELETE FROM wishlist WHERE id = ?`)
  d.transaction(() => ids.forEach((i) => del.run(i)))()
}

export function wishCsv(ids: number[]): string {
  const want = new Set(ids)
  const rows = (db().prepare(`SELECT * FROM wishlist ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, id`).all() as WishDb[]).filter((r) => want.has(r.id))
  // A leading =, + or @ would run as a formula in Excel.
  const cell = (s: string): string => {
    const v = /^[=+@\t]/.test(s) ? `'${s}` : s
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  }
  const lines = rows.map((r) => [r.artist, r.title, r.album, r.kind === 'make' ? 'Get made' : 'Find', partOf(r) === 'any' ? '' : partOf(r), r.notes, r.done_ms ? 'yes' : ''].map(cell).join(','))
  return '\ufeff' + ['Artist,Title,Album,Plan,Needs,Notes,Done', ...lines].join('\r\n') + '\r\n'
}
