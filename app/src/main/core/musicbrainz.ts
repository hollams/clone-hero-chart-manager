// MusicBrainz lookups for the album checker (YARG additions). Free, no key.
// Their rules: at most one request a second, and a 503 when the server is busy,
// so requests go one at a time and a busy answer is retried for a while.

import type { AlbumCandidate, AlbumEdition } from '../../shared/types'

const API = 'https://musicbrainz.org/ws/2/'
const HEADERS = { 'User-Agent': 'YargChartManager/1.7.1', Accept: 'application/json' }
const GAP_MS = 1100
const TRIES = 10

export interface MbTrack {
  disc: number
  n: number
  title: string
  lengthSeconds: number | null
  artist: string
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
let line: Promise<unknown> = Promise.resolve()
let last = 0
/** Goes up when the user cancels or opens something else; older requests then stop. */
let turn = 0

/** Drop the lookups that are running or waiting, so a new one doesn't queue behind them. */
export function cancelLookups(): void {
  turn++
}

async function request(path: string, mine: number): Promise<Record<string, unknown>> {
  for (let i = 1; ; i++) {
    if (mine === turn) await sleep(Math.max(0, last + GAP_MS - Date.now()))
    if (mine !== turn) throw new Error('Lookup canceled')
    last = Date.now()
    let res: Response
    try {
      res = await fetch(API + path, { headers: HEADERS, signal: AbortSignal.timeout(15000) })
    } catch {
      if (i >= 3) throw new Error("Can't reach MusicBrainz. Check your internet connection and try again.")
      continue
    }
    if (res.ok) return (await res.json()) as Record<string, unknown>
    if (res.status === 404) throw new Error('MusicBrainz no longer has this album. Try "Change album".')
    if ((res.status !== 503 && res.status !== 429) || i >= TRIES) {
      throw new Error(res.status === 503 || res.status === 429 ? 'MusicBrainz is busy right now. Try again in a minute.' : `MusicBrainz error ${res.status}`)
    }
    const wait = Number(res.headers.get('retry-after')) || 1
    await sleep(Math.min(10, wait) * 1000 + Math.min(i, 4) * 300)
  }
}

/** One request at a time, in the order asked. */
function get(path: string): Promise<Record<string, unknown>> {
  const mine = turn
  const run = line.then(() => request(path, mine))
  line = run.catch(() => undefined)
  return run
}

// ── Answers, trimmed to what the app uses ──────────────────────────────────

interface Credit {
  name?: string
  joinphrase?: string
}
const credit = (c: unknown): string =>
  ((c as Credit[] | undefined) ?? []).map((x) => (x.name ?? '') + (x.joinphrase ?? '')).join('')

const quote = (s: string): string => `"${s.replace(/[\\"]/g, ' ').trim()}"`

async function groups(params: string): Promise<AlbumCandidate[]> {
  const j = await get(`release-group?${params}&fmt=json&limit=25`)
  return ((j['release-groups'] as Record<string, unknown>[]) ?? []).map((g) => ({
    id: g.id as string,
    title: (g.title as string) ?? '',
    artist: credit(g['artist-credit']),
    year: parseInt((g['first-release-date'] as string) ?? '', 10) || null,
    type: (g['primary-type'] as string) ?? '',
    kinds: (g['secondary-types'] as string[]) ?? [],
    releases: (g.count as number) ?? ((g.releases as unknown[]) ?? []).length
  }))
}

export async function findAlbums(artist: string, album: string): Promise<AlbumCandidate[]> {
  // "The Bee Gees" is "Bee Gees" there; without "The" both spellings are found.
  const who = artist.replace(/^the\s+(?=\S)/i, '')
  const list = await groups(`query=${encodeURIComponent(`releasegroup:${quote(album)} AND artist:${quote(who)}`)}`)
  return list.length ? list : searchAlbums(`${who} ${album}`)
}

/** Free text such as "green day dookie". */
export function searchAlbums(text: string): Promise<AlbumCandidate[]> {
  return groups(`query=${encodeURIComponent(text)}&dismax=true`)
}

const VIDEO = /dvd|blu-?ray|vhs|laserdisc|video/i

export async function albumEditions(groupId: string): Promise<AlbumEdition[]> {
  const j = await get(`release?release-group=${encodeURIComponent(groupId)}&inc=media&fmt=json&limit=100`)
  return ((j.releases as Record<string, unknown>[]) ?? []).map((r) => {
    const media = ((r.media as Record<string, unknown>[]) ?? []).filter((m) => !VIDEO.test((m.format as string) ?? '') || /dvd-?audio/i.test((m.format as string) ?? ''))
    return {
      id: r.id as string,
      title: (r.title as string) ?? '',
      date: (r.date as string) ?? '',
      country: (r.country as string) ?? '',
      note: (r.disambiguation as string) ?? '',
      format: [...new Set(media.map((m) => (m.format as string) || ''))].filter(Boolean).join(' + '),
      tracks: media.reduce((n, m) => n + ((m['track-count'] as number) ?? 0), 0),
      official: r.status === 'Official'
    }
  })
}

export async function editionTracks(releaseId: string): Promise<MbTrack[]> {
  const j = await get(`release/${encodeURIComponent(releaseId)}?inc=recordings+artist-credits&fmt=json`)
  const album = credit(j['artist-credit'])
  const out: MbTrack[] = []
  for (const m of (j.media as Record<string, unknown>[]) ?? []) {
    if (VIDEO.test((m.format as string) ?? '') && !/dvd-?audio/i.test((m.format as string) ?? '')) continue
    for (const t of (m.tracks as Record<string, unknown>[]) ?? []) {
      const who = credit(t['artist-credit'])
      out.push({
        disc: (m.position as number) ?? 1,
        n: (t.position as number) ?? out.length + 1,
        title: (t.title as string) ?? '',
        lengthSeconds: t.length ? Math.round((t.length as number) / 1000) : null,
        artist: who === album ? '' : who
      })
    }
  }
  return out
}
