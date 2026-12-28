// Album checker (YARG additions): comparing an album's tracklist with the songs
// you have, and choosing the right album and edition from MusicBrainz results.
// Pure functions only (no database, no network), so they are easy to test.

import type { AlbumCandidate, AlbumEdition } from '../../shared/types'

// ── Titles ─────────────────────────────────────────────────────────────────

const TAGS = /<\/?(?:color|b|i|u|s|size|material|quad|sprite|alpha|mark|noparse)\b[^>]*>/gi

/** Lowercase letters and digits of any script; "&" = "and", accents and punctuation dropped. */
export function plain(s: string): string {
  return s
    .replace(TAGS, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\bpt\b/g, 'part')
    .trim()
}
const squash = (s: string): string => plain(s).replace(/ /g, '')

export type Variant = '' | 'live' | 'acoustic' | 'demo' | 'remix' | 'instrumental' | 'cover'
const VARIANTS: [Variant, RegExp][] = [
  ['live', /\blive\b|\bunplugged\b|\bin concert\b/i],
  ['acoustic', /\bacoustic\b/i],
  ['demo', /\bdemos?\b|\bouttakes?\b|\brehearsal\b|\brough mix\b/i],
  ['remix', /\bre-?mix(ed)?\b|\bdub\b/i],
  ['instrumental', /\binstrumental\b|\bkaraoke\b|\bbacking track\b/i],
  ['cover', /\bcover(ed)?\b|\btribute\b/i]
]
function variantOf(note: string): Variant {
  return VARIANTS.find(([, re]) => re.test(note))?.[0] ?? ''
}

// Notes that say nothing about which song it is: charting and release details.
const NOISE =
  /^(\d+\s*x(\s.*)?|.*\b(bass pedals?|pedal|expert\+?|rb\d?|rock band|remaster(ed)?|mono|stereo|version|edit|mix|explicit|clean|bonus( track)?|feat|ft|featuring|with|from|album|single|radio|re-?recorded|re-?record|hd|hq|chart(ed)?|full band|pro drums|taylor'?s)\b.*)$/i

export interface TitleKey {
  /** The title with only noise and variant notes removed. */
  full: string
  /** Also without any other bracketed part, or '' when there was none. */
  base: string
  variant: Variant
}

export function titleKey(raw: string): TitleKey {
  let s = raw.replace(TAGS, '')
  let variant: Variant = ''
  const kept: string[] = []
  // Bracketed parts: drop notes, keep real parts of the title in `full`.
  s = s.replace(/[([{]([^()[\]{}]*)[)\]}]/g, (m, inner: string, at: number) => {
    const v = variantOf(inner)
    // "(Live and Let Die)"-style openings are part of the title, not a note.
    if (v && at > 0) {
      variant = variant || v
      return ' '
    }
    if (NOISE.test(inner.trim()) && at > 0) return ' '
    kept.push(m)
    return ` \u0001${inner}\u0002 `
  })
  // "Song - Live at Wembley", "Song - 2011 Remaster"
  const dash = /\s[-–—]\s([^-–—]+)$/.exec(s)
  if (dash && dash.index > 0 && !dash[1].includes('\u0001')) {
    const v = variantOf(dash[1])
    if (v || NOISE.test(dash[1].trim())) {
      variant = variant || v
      s = s.slice(0, dash.index)
    }
  }
  s = s.replace(/\s(feat|ft|featuring)\.?\s.*$/i, '')
  // "Outlaw Torn" / "The Outlaw Torn"
  const noThe = (x: string): string => plain(x).replace(/^the (?=.)/, '').replace(/ /g, '')
  const full = noThe(s)
  const base = kept.length ? noThe(s.replace(/\u0001[^\u0002]*\u0002/g, ' ')) : ''
  return { full: full || squash(raw), base, variant }
}

/** Same key for the same song on any edition of an album. */
export function trackKey(title: string): string {
  const k = titleKey(title)
  return k.variant ? `${k.full}|${k.variant}` : k.full
}

const digits = (s: string): string => s.replace(/\D/g, '')

/** At most one letter added, dropped or changed ("Runnin" / "Running"). */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 8 || digits(a) !== digits(b)) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  let x = a.length - 1
  let y = b.length - 1
  while (x >= i && y >= i && a[x] === b[y]) {
    x--
    y--
  }
  return x - i <= 0 && y - i <= 0
}

/** Same song, whatever the variant? */
export function sameTitle(a: TitleKey, b: TitleKey): boolean {
  if (!a.full || !b.full) return false
  if (a.full === b.full || oneOff(a.full, b.full)) return true
  // One side leaves out a bracketed part: "Satisfaction" / "(I Can't Get No) Satisfaction".
  // If both have one, they must agree ("Song (Part 1)" is not "Song (Part 2)").
  if (a.base && !b.base && a.base.length > 2) return a.base === b.full
  if (b.base && !a.base && b.base.length > 2) return b.base === a.full
  return false
}

// ── Artists and albums ─────────────────────────────────────────────────────

const words = (s: string): string => plain(s).replace(/^the /, '')

export function artistMatches(a: string, b: string): boolean {
  const x = words(a)
  const y = words(b)
  if (!x || !y) return false
  if (x.replace(/ /g, '') === y.replace(/ /g, '')) return true
  const [short, long] = x.length < y.length ? [x, y] : [y, x]
  return short.length >= 3 && ` ${long} `.includes(` ${short} `)
}

const EDITION =
  /\b(deluxe|expanded|remaster(ed)?|anniversary|edition|bonus|special|limited|reissue|explicit|clean|single|ep|disc \d+|cd ?\d+|remix(ed)?|version)\b/i

/** Album name without "(Deluxe Edition)", "[Remastered]", "- 2011 Remaster". */
export function albumName(s: string): string {
  const out = s
    .replace(TAGS, '')
    .replace(/\s*[([]([^()[\]]*)[)\]]/g, (m, inner: string) => (EDITION.test(inner) ? '' : m))
    .replace(/\s+[-–—]\s+[^-–—]*$/, (m) => (EDITION.test(m) ? '' : m))
    .trim()
  return out || s.trim()
}
export const albumKey = (s: string): string => squash(albumName(s))

/** "X feat. Y" is on X's album. Nothing else is cut: AC/DC, "Earth, Wind & Fire", "Sleeping with Sirens". */
export function leadArtist(a: string): string {
  return a.replace(TAGS, '').split(/\s*[([]?\b(?:featuring|feat|ft)\b\.?\s/i)[0]?.trim() || a.trim()
}
/** Also the first name of a joint credit ("A & B", "A with B"), for finding charts that credit only A. */
export function artistNames(a: string): string[] {
  const lead = leadArtist(a)
  return [...new Set([a, lead, lead.split(/\s+(?:&|and|with|x|vs\.?)\s+|\s*[,;]\s*|\s+\/\s+/i)[0]])].filter(Boolean)
}
export const groupKey = (artist: string, album: string): string => `${words(leadArtist(artist)).replace(/ /g, '')}|${albumKey(album)}`

// ── Which of your songs are on the album ───────────────────────────────────

export interface MatchTrack {
  title: string
  /** Artist credited on the track, when it isn't the album artist. */
  artist?: string
}
export interface MatchSong {
  title: string
  artist: string
  album: string
}
export interface TrackMatch<S> {
  song: S
  sameAlbum: boolean
  /** What kind of version your song is, when the album's isn't that ('' = same kind). */
  variant: Variant
}

/** The songs in a joined title such as "F.O.D. / All by Myself"; none for a normal one. */
function titleParts(title: string): TitleKey[] {
  const parts = title.split(/\s*\/\s*/).filter((p) => squash(p).length > 2)
  return parts.length > 1 ? parts.map(titleKey) : []
}

/** Songs that can match, indexed so that big libraries stay quick. */
export class SongIndex<S extends MatchSong> {
  private keys = new Map<string, { song: S; key: TitleKey }[]>()
  constructor(songs: S[]) {
    for (const song of songs) {
      const key = titleKey(song.title)
      // "Brain Stew / Jaded" charted as one song covers both tracks.
      for (const k of [key, ...titleParts(song.title)]) this.add(song, k)
    }
  }
  private add(song: S, key: TitleKey): void {
    for (const k of new Set([key.full.slice(0, 3), key.base.slice(0, 3)])) {
      if (!k) continue
      const list = this.keys.get(k)
      if (list) list.push({ song, key })
      else this.keys.set(k, [{ song, key }])
    }
  }
  /** Matches for a track title; a joined track is found by any of its songs. */
  findTitle(title: string): { song: S; key: TitleKey }[] {
    const whole = this.find(titleKey(title))
    return whole.length ? whole : titleParts(title).flatMap((k) => this.find(k))
  }
  find(key: TitleKey): { song: S; key: TitleKey }[] {
    const seen = new Set<S>()
    const out: { song: S; key: TitleKey }[] = []
    for (const k of new Set([key.full.slice(0, 3), key.base.slice(0, 3)])) {
      for (const e of (k && this.keys.get(k)) || []) {
        if (seen.has(e.song) || !sameTitle(key, e.key)) continue
        seen.add(e.song)
        out.push(e)
      }
    }
    return out
  }
}

/** Your best match for each track, or null. */
export function matchTracks<S extends MatchSong>(
  album: { artist: string; title: string; live?: boolean },
  tracks: MatchTrack[],
  index: SongIndex<S>,
  /** Songs worth having over any that aren't, e.g. ones with a drum part. */
  good: (s: S) => boolean = () => true
): (TrackMatch<S> | null)[] {
  const keys = tracks.map((t) => titleKey(t.title))
  const wantAlbum = albumKey(album.title)
  return tracks.map((t, i) => {
    let best: { m: TrackMatch<S>; score: number } | null = null
    for (const { song, key } of index.findTitle(t.title)) {
      if (!artistMatches(song.artist, t.artist || album.artist) && !(t.artist && artistMatches(song.artist, album.artist))) continue
      const sameAlbum = !!song.album && albumKey(song.album) === wantAlbum
      const own = key.variant
      const want = keys[i].variant
      let variant: Variant = ''
      if (own !== want) {
        // The edition has both the song and a demo/live take: each song goes to its own kind.
        if (keys.some((k, j) => j !== i && k.variant === own && sameTitle(k, keys[i]))) continue
        if (!(album.live && own === 'live')) variant = own
      }
      const exact = key.full === keys[i].full
      const score = (good(song) ? 8 : 0) + (sameAlbum ? 4 : 0) + (variant ? 0 : 2) + (exact ? 1 : 0)
      if (!best || score > best.score) best = { m: { song, sameAlbum, variant }, score }
    }
    return best?.m ?? null
  })
}

// ── Choosing the album and edition ─────────────────────────────────────────

/** Best first; `sure` when the first one can be opened without asking. */
export function rankAlbums(
  list: AlbumCandidate[],
  want: { artist: string; album: string; year?: number | null }
): { list: AlbumCandidate[]; sure: boolean } {
  const target = albumKey(want.album)
  const score = (c: AlbumCandidate): number => {
    let s = 0
    if (albumKey(c.title) === target) s += 100
    if (artistMatches(c.artist, want.artist)) s += 60
    if (c.type === 'Album') s += 12
    else if (c.type === 'EP') s += 6
    if (c.kinds.some((k) => /demo|interview|spokenword|audiobook|bootleg/i.test(k))) s -= 15
    if (want.year && c.year) s += Math.abs(want.year - c.year) <= 1 ? 10 : Math.abs(want.year - c.year) > 5 ? -4 : 0
    // Many releases = the well-known one, not a bootleg with the same name.
    return s + Math.min(12, Math.log2(1 + c.releases) * 2.5)
  }
  const ranked = list.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s)
  return { list: ranked.map((r) => r.c), sure: (ranked[0]?.s ?? 0) >= 160 }
}

const EXTRA = /deluxe|bonus|expanded|limited|special|anniversary|remaster|collector|super|box|tour edition|japan/i

/** The original standard edition: the usual track count among the earliest official releases. */
export function pickEdition(list: AlbumEdition[]): AlbumEdition | null {
  if (!list.length) return null
  const first = (l: AlbumEdition[], test: (e: AlbumEdition) => boolean): AlbumEdition[] => {
    const f = l.filter(test)
    return f.length ? f : l
  }
  let l = first(list, (e) => e.tracks > 0)
  l = first(l, (e) => e.official)
  l = first(l, (e) => !!e.date)
  l = first(l, (e) => !EXTRA.test(`${e.title} ${e.note}`) && e.country !== 'JP')
  const start = Math.min(...l.map((e) => Number(e.date.slice(0, 4)) || 9999))
  l = first(l, (e) => (Number(e.date.slice(0, 4)) || 9999) <= start + 1)
  const n = new Map<number, number>()
  for (const e of l) n.set(e.tracks, (n.get(e.tracks) ?? 0) + 1)
  const usual = [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]
  // "1994" alone sorts after full dates of that year.
  const when = (e: AlbumEdition): string => (e.date || '9999').padEnd(10, '~')
  return l.filter((e) => e.tracks === usual).sort((a, b) => when(a).localeCompare(when(b)))[0]
}

/** One entry per real difference, for the edition menu (`keep` always stays). */
export function distinctEditions(list: AlbumEdition[], keep: string | null): AlbumEdition[] {
  const seen = new Map<string, AlbumEdition>()
  const sorted = [...list].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
  for (const e of sorted) {
    if (!e.tracks) continue
    const note = EXTRA.test(`${e.title} ${e.note}`) ? plain(`${e.title} ${e.note}`) : ''
    const k = `${e.tracks}|${note}`
    if (!seen.has(k) || e.id === keep) seen.set(k, e)
  }
  return [...seen.values()].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
}
