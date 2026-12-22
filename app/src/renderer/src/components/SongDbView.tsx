// Song database: every song in your library from a SQLite index, with fast
// search, sort and filters (video, video delay, genre, decade, instruments),
// plus YARG playlist export, CSV export and the video delay tool.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { InstrumentDifficulties, SongDbRow } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { INSTRUMENTS, formatLength, stripTags } from '../utils'
import { Icon } from './Icon'
import { PlInstruments } from './PlaylistImportModal'
import { ToolHead } from './SetlistsView'
import { VideoSyncDialog, VideoSyncQueue, type SyncQueueItem } from './VideoSyncDialog'
import { BatchSyncDialog, type BatchEntry } from './BatchSyncDialog'
import { FindVideosDialog, type FindSong } from './FindVideosDialog'
import './SongDbView.css'

type SortKey = 'artist' | 'title' | 'album' | 'genre' | 'year' | 'charter' | 'length' | 'video' | 'added'
/** Filter chips. Any number can be on; right-click makes one mean "not this". */
type ChipKey =
  | 'has' | 'missing' | 'needsDelay' | 'hasDelay' | 'auto' | 'manual' | 'notSynced' | 'venue' | 'multiple' | 'loose'
  | 'noChart' | 'noIni' | 'noArt'
type Chips = Partial<Record<ChipKey, 'on' | 'not'>>

const CHIP_TEST: Record<ChipKey, (r: SongDbRow, loose: string | undefined) => boolean> = {
  has: (r) => !!r.videoFile,
  missing: (r) => !r.videoFile,
  needsDelay: (r) => !!r.videoFile && r.videoStartTime === null,
  hasDelay: (r) => !!r.videoFile && r.videoStartTime !== null,
  auto: (r) => r.syncedBy === 'auto',
  manual: (r) => r.syncedBy === 'manual',
  notSynced: (r, l) => !r.syncedBy && !!(r.videoFile || l),
  venue: (r) => r.hasVenue,
  multiple: (r) => r.videoCount > 1,
  loose: (r, l) => !r.videoFile && !!l,
  noChart: (r) => !r.chartFile,
  noIni: (r) => !r.hasIni,
  noArt: (r) => !r.hasArt
}
const CHIP_KEYS = Object.keys(CHIP_TEST) as ChipKey[]

/** A song has only one of these, so ticking several means "any of them". */
const SYNC_STATE: ChipKey[] = ['auto', 'manual', 'notSynced']
/** Pairs that can never both be true: turning one on turns the other off. */
const CLASH: [ChipKey, ChipKey][] = [
  ['has', 'missing'], ['needsDelay', 'missing'], ['hasDelay', 'missing'], ['multiple', 'missing'],
  ['has', 'loose'], ['needsDelay', 'loose'], ['hasDelay', 'loose'], ['multiple', 'loose'],
  ['needsDelay', 'hasDelay']
]

function chipsMatch(chips: Chips, r: SongDbRow, loose: string | undefined): boolean {
  let anySync = false
  let hitSync = false
  for (const k of CHIP_KEYS) {
    const want = chips[k]
    if (!want) continue
    const is = CHIP_TEST[k](r, loose)
    if (want === 'not') {
      if (is) return false
    } else if (SYNC_STATE.includes(k)) {
      anySync = true
      hitSync ||= is
    } else if (!is) return false
  }
  return !anySync || hitSync
}

const ROW_H = 38

// Kept between visits to the tool within one session.
let memo: {
  search: string
  chips: Chips
  genre: string
  decade: string
  insts: string[]
  sort: SortKey
  asc: boolean
} = { search: '', chips: {}, genre: '', decade: '', insts: [], sort: 'artist', asc: true }

function cmp(a: string | number | null, b: string | number | null): number {
  if (a === b) return 0
  if (a === null || a === '') return 1
  if (b === null || b === '') return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true })
}

function sortValue(r: SongDbRow, k: SortKey): string | number | null {
  switch (k) {
    case 'artist':
      return stripTags(r.artist)
    case 'title':
      return stripTags(r.title)
    case 'album':
      return stripTags(r.album)
    case 'genre':
      return r.genre
    case 'year':
      return r.year
    case 'charter':
      return stripTags(r.charter)
    case 'length':
      return r.lengthSeconds
    case 'video':
      return r.videoFile ? (r.videoStartTime !== null ? 2 : 1) : 0
    case 'added':
      return r.addedMs
  }
}

function hasPart(d: InstrumentDifficulties, inst: string): boolean {
  return d[inst as keyof InstrumentDifficulties] !== undefined
}

function ago(ms: number | null): string {
  if (!ms) return 'never'
  const m = Math.round((Date.now() - ms) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} h ago`
  return new Date(ms).toLocaleDateString()
}

export function SongDbView({ onReveal }: { onReveal: (rel: string) => void }): JSX.Element {
  const [rows, setRows] = useState<SongDbRow[] | null>(null)
  const [lastScan, setLastScan] = useState<number | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [search, setSearch] = useState(memo.search)
  const [chips, setChips] = useState<Chips>(memo.chips)
  const [genre, setGenre] = useState(memo.genre)
  const [decade, setDecade] = useState(memo.decade)
  const [insts, setInsts] = useState<string[]>(memo.insts)
  const [sort, setSort] = useState<SortKey>(memo.sort)
  const [asc, setAsc] = useState(memo.asc)
  useEffect(() => {
    memo = { search, chips, genre, decade, insts, sort, asc }
  }, [search, chips, genre, decade, insts, sort, asc])

  const [sel, setSel] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [plDialog, setPlDialog] = useState<{ name: string; author: string } | null>(null)
  const [syncFor, setSyncFor] = useState<{ songAbs: string; videoPath: string | null } | null>(null)
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[] | null>(null)
  const [find, setFind] = useState<FindSong[] | null>(null)
  const [batch, setBatch] = useState<BatchEntry[] | null>(null)
  // Loose videos (Video library) that match songs without a video: song → video.
  const [loose, setLoose] = useState<Record<string, string>>({})

  const flash = (s: string): void => {
    setNotice(s)
    window.setTimeout(() => setNotice((n) => (n === s ? null : n)), 4000)
  }

  const reload = useCallback(async () => {
    try {
      const [list, last] = await Promise.all([window.api.songDbList(), window.api.songDbLastScan()])
      setRows(list)
      setLastScan(last)
      void window.api.videoLibForSongs().then(setLoose).catch(() => {})
      return { list, last }
    } catch (e) {
      setError(userMsg(e))
      return null
    }
  }, [])

  const scan = useCallback(
    async (full: boolean, force = false) => {
      setError(null)
      try {
        const r = await window.api.songDbScan(full, force)
        if (r.skipped) return // a scan from the last few minutes is still good
        // Keep the loose-video list current too (quick: file names only).
        await window.api.videoLibScan().catch(() => null)
        await reload()
        const bits = [`${r.total} songs`]
        if (r.added) bits.push(`${r.added} new`)
        if (r.updated) bits.push(`${r.updated} changed`)
        if (r.removed) bits.push(`${r.removed} removed`)
        flash(`Scanned: ${bits.join(', ')} (${(r.ms / 1000).toFixed(1)} s)`)
      } catch (e) {
        setError(userMsg(e))
      } finally {
        setProgress(null)
      }
    },
    [reload]
  )

  // First open: show what's stored right away, then pick up changes.
  useEffect(() => {
    const offP = window.api.onSongDbProgress((p) => setProgress(p))
    const offC = window.api.onSongDbChanged(() => void reload())
    void reload().then((r) => {
      if (r) void scan(false)
    })
    return () => {
      offP()
      offC()
    }
  }, [reload, scan])

  // ── Facets ──
  const genres = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows ?? []) if (r.genre) m.set(r.genre, (m.get(r.genre) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows])
  const decades = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows ?? []) if (r.year && r.year > 1900) {
      const d = `${Math.floor(r.year / 10) * 10}s`
      m.set(d, (m.get(d) ?? 0) + 1)
    }
    return [...m.entries()].sort()
  }, [rows])
  const counts = useMemo(() => {
    const c = Object.fromEntries(CHIP_KEYS.map((k) => [k, 0])) as Record<ChipKey, number>
    for (const r of rows ?? []) for (const k of CHIP_KEYS) if (CHIP_TEST[k](r, loose[r.abs])) c[k]++
    return c
  }, [rows, loose])

  // ── Filter + sort ──
  const visible = useMemo(() => {
    if (!rows) return []
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    const out = rows.filter((r) => {
      if (!chipsMatch(chips, r, loose[r.abs])) return false
      if (genre && r.genre !== genre) return false
      if (decade && !(r.year && `${Math.floor(r.year / 10) * 10}s` === decade)) return false
      for (const i of insts) if (!hasPart(r.difficulties, i)) return false
      if (words.length) {
        const hay = `${stripTags(r.artist)} ${stripTags(r.title)} ${stripTags(r.album)} ${stripTags(r.charter)} ${r.genre} ${r.folder}`.toLowerCase()
        for (const w of words) if (!hay.includes(w)) return false
      }
      return true
    })
    out.sort((a, b) => {
      const c = cmp(sortValue(a, sort), sortValue(b, sort))
      const tie = c || cmp(stripTags(a.artist), stripTags(b.artist)) || cmp(stripTags(a.title), stripTags(b.title))
      return asc ? tie : -tie
    })
    return out
  }, [rows, search, chips, genre, decade, insts, sort, asc, loose])

  // Drop selections that are no longer in the list at all.
  useEffect(() => {
    if (!rows) return
    const all = new Set(rows.map((r) => r.abs))
    setSel((s) => {
      const n = new Set([...s].filter((a) => all.has(a)))
      return n.size === s.size ? s : n
    })
  }, [rows])

  // ── Virtual list ──
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(600)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    return () => ro.disconnect()
  }, [rows !== null])
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [search, chips, genre, decade, insts])
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 8)
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + 8)
  const slice = visible.slice(first, last)

  const clickRow = (e: React.MouseEvent, r: SongDbRow): void => {
    if (e.shiftKey && anchor) {
      const a = visible.findIndex((x) => x.abs === anchor)
      const b = visible.findIndex((x) => x.abs === r.abs)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSel((s) => {
          const n = e.ctrlKey || e.metaKey ? new Set(s) : new Set<string>()
          for (let i = lo; i <= hi; i++) n.add(visible[i].abs)
          return n
        })
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSel((s) => {
        const n = new Set(s)
        if (n.has(r.abs)) n.delete(r.abs)
        else n.add(r.abs)
        return n
      })
    } else {
      setSel(new Set([r.abs]))
    }
    setAnchor(r.abs)
  }
  const toggleRow = (r: SongDbRow): void => {
    setSel((s) => {
      const n = new Set(s)
      if (n.has(r.abs)) n.delete(r.abs)
      else n.add(r.abs)
      return n
    })
    setAnchor(r.abs)
  }
  const allVisibleSelected = visible.length > 0 && visible.every((r) => sel.has(r.abs))
  const toggleAll = (): void => {
    setSel((s) => {
      if (allVisibleSelected) {
        const n = new Set(s)
        visible.forEach((r) => n.delete(r.abs))
        return n
      }
      const n = new Set(s)
      visible.forEach((r) => n.add(r.abs))
      return n
    })
  }

  // Ctrl+A selects what's shown, Esc clears.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSel(new Set(visible.map((r) => r.abs)))
      } else if (e.key === 'Escape' && !plDialog) setSel(new Set())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, plDialog])

  const selected = useMemo(() => visible.filter((r) => sel.has(r.abs)), [visible, sel])
  // Selection outside the current filter still counts for exports.
  const selectedAll = useMemo(() => (rows ?? []).filter((r) => sel.has(r.abs)), [rows, sel])
  const hiddenSelected = selectedAll.length - selected.length
  // Auto-sync: songs with a video, leaving out ones already auto-synced.
  const [skipAuto, setSkipAuto] = useState(true)
  const noVideo = selectedAll.filter((r) => !r.videoFile && !loose[r.abs])
  const withVideo = selectedAll.filter((r) => r.videoFile || loose[r.abs])
  const autoList = skipAuto ? withVideo.filter((r) => !r.syncedBy) : withVideo
  const autoSkipped = withVideo.length - autoList.length
  // The song single-song actions (sync, open folder) apply to: the only one
  // selected, else the only visible one selected, else the one clicked last.
  const single =
    selectedAll.length === 1
      ? selectedAll[0]
      : selected.length === 1
        ? selected[0]
        : (anchor && sel.has(anchor) ? selectedAll.find((r) => r.abs === anchor) : undefined) ?? null

  const headerSort = (k: SortKey): void => {
    if (sort === k) setAsc(!asc)
    else {
      setSort(k)
      setAsc(!(k === 'added' || k === 'year' || k === 'video'))
    }
  }
  const Th = ({ k, label, className }: { k: SortKey; label: string; className?: string }): JSX.Element => (
    <button type="button" className={`sdb__th ${className ?? ''} ${sort === k ? 'sdb__th--on' : ''}`} onClick={() => headerSort(k)}>
      {label}
      {sort === k ? <span className="sdb__arrow">{asc ? '▲' : '▼'}</span> : null}
    </button>
  )

  const openPlaylistDialog = async (): Promise<void> => {
    const author = (await window.api.songDbGetSetting('yargPlaylistAuthor')) ?? ''
    setPlDialog({ name: '', author })
  }
  const savePlaylist = async (): Promise<void> => {
    if (!plDialog) return
    const name = plDialog.name.trim()
    if (!name) return
    try {
      const res = await window.api.songDbExportYargPlaylist(
        selectedAll.map((r) => r.abs),
        name,
        plDialog.author.trim()
      )
      setPlDialog(null)
      if (res) flash(`Saved "${name}" with ${res.count} songs${res.skipped ? ` (${res.skipped} had no chart and were skipped)` : ''}`)
    } catch (e) {
      setError(userMsg(e))
    }
  }
  const exportCsv = async (onlySelected: boolean): Promise<void> => {
    try {
      const list = onlySelected ? selectedAll.map((r) => r.abs) : visible.map((r) => r.abs)
      const path = await window.api.songDbExportCsv(list)
      if (path) flash(`Exported ${list.length} songs to CSV`)
    } catch (e) {
      setError(userMsg(e))
    }
  }
  const syncVideo = (r: SongDbRow): void => {
    setSyncFor({ songAbs: r.abs, videoPath: r.videoFile ? null : loose[r.abs] ?? null })
  }

  const filtersOn = !!(search || Object.keys(chips).length || genre || decade || insts.length)
  const clearFilters = (): void => {
    setSearch('')
    setChips({})
    setGenre('')
    setDecade('')
    setInsts([])
  }

  /** Click: on / off. Right-click: "not this" / off. */
  const flipChip = (k: ChipKey, to: 'on' | 'not'): void =>
    setChips((c) => {
      const n = { ...c }
      if (n[k] === to) {
        delete n[k]
        return n
      }
      n[k] = to
      if (to === 'on') {
        for (const [a, b] of CLASH) {
          const other = a === k ? b : b === k ? a : null
          if (other && n[other] === 'on') delete n[other]
        }
      }
      return n
    })

  const chip = (k: ChipKey, label: string, title?: string): JSX.Element => {
    const st = chips[k]
    return (
      <button
        type="button"
        className={`sdb__chip ${st === 'on' ? 'sdb__chip--on' : st === 'not' ? 'sdb__chip--not' : ''}`}
        aria-pressed={!!st}
        onClick={() => flipChip(k, 'on')}
        onContextMenu={(e) => {
          e.preventDefault()
          flipChip(k, 'not')
        }}
        title={`${title ? `${title}\n` : ''}Click to filter, right-click for the opposite`}
      >
        {st === 'not' ? <span className="sdb__chipnot">not</span> : null}
        <span className="sdb__chiplabel">{label}</span>
        <span className="sdb__chipn">{st === 'not' ? (rows?.length ?? 0) - counts[k] : counts[k]}</span>
      </button>
    )
  }

  return (
    <div className="ltool sdb" style={{ '--sc': 'var(--accent-2)' } as React.CSSProperties}>
      <ToolHead
        icon="levels"
        color="var(--accent-2)"
        title="Song database"
        sub={
          rows
            ? `${rows.length.toLocaleString()} songs indexed · last scan ${ago(lastScan)}`
            : 'Indexing your library…'
        }
      >
        {notice ? (
          <span className="stv__notice">
            <Icon name="check" size={12} /> {notice}
          </span>
        ) : null}
        {progress ? (
          <span className="sdb__progress">
            Scanning{progress.total ? ` ${progress.done.toLocaleString()} / ${progress.total.toLocaleString()}` : '…'}
          </span>
        ) : null}
        <button className="lib__btn" disabled={!!progress} onClick={() => void scan(false, true)} title="Pick up new, changed and removed songs">
          <Icon name="refresh" size={14} /> Rescan
        </button>
        <button className="lib__btn" disabled={!!progress} onClick={() => void scan(true)} title="Re-read every song folder from scratch">
          Full rescan
        </button>
        <button className="lib__btn" disabled={!rows?.length} onClick={() => void exportCsv(false)} title="Export the songs shown below">
          <Icon name="file" size={14} /> Export CSV
        </button>
      </ToolHead>

      <div className="sdb__filters">
        <div className="sdb__search">
          <Icon name="search" size={14} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search artist, title, album, charter, genre or folder"
            spellCheck={false}
          />
          {search ? (
            <button type="button" className="sdb__x" onClick={() => setSearch('')} title="Clear search">
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
        <div className="sdb__row">
          <span className="ltool__label">Video</span>
          {chip('has', 'Has video')}
          {chip('missing', 'No video')}
          {chip('needsDelay', 'Video, no delay set', 'Has a video but no video_start_time in song.ini')}
          {chip('hasDelay', 'Delay set')}
          {chip('auto', 'Auto-synced', 'Songs whose delay was set by auto-detect in this app')}
          {chip('manual', 'Synced by hand', 'Songs whose delay you set yourself in this app')}
          {chip('notSynced', 'Not synced yet', 'Songs that have a video (or one waiting in your Video library) and have not been synced in this app')}
          {chip('venue', 'Has venue', 'The chart has a VENUE track (lighting and camera cues)')}
          {chip('multiple', 'Multiple videos', 'More than one video file in the song folder')}
          {chip('loose', 'Video in library', 'No video in the song folder, but a matching video is in your Video library')}
          <span className="sdb__gap" />
          <span className="ltool__label">Check</span>
          {chip('noChart', 'No chart')}
          {chip('noIni', 'No song.ini')}
          {chip('noArt', 'No album art')}
        </div>
        <div className="sdb__row">
          <span className="ltool__label">Parts</span>
          {INSTRUMENTS.map((i) => (
            <button
              key={i.id}
              type="button"
              className={`sdb__inst ${insts.includes(i.id) ? 'sdb__inst--on' : ''}`}
              style={{ '--ic': i.color } as React.CSSProperties}
              onClick={() => setInsts(insts.includes(i.id) ? insts.filter((x) => x !== i.id) : [...insts, i.id])}
              title={`Only songs with a ${i.label.toLowerCase()} part`}
            >
              <Icon name={i.icon} size={14} />
            </button>
          ))}
          <span className="sdb__gap" />
          <select className="sdb__select" value={genre} onChange={(e) => setGenre(e.target.value)}>
            <option value="">All genres</option>
            {genres.map(([g, n]) => (
              <option key={g} value={g}>
                {g} ({n})
              </option>
            ))}
          </select>
          <select className="sdb__select" value={decade} onChange={(e) => setDecade(e.target.value)}>
            <option value="">All years</option>
            {decades.map(([d, n]) => (
              <option key={d} value={d}>
                {d} ({n})
              </option>
            ))}
          </select>
          {filtersOn ? (
            <button type="button" className="sdb__clear" onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
          <span className="sdb__count">
            {visible.length.toLocaleString()} shown
          </span>
        </div>
      </div>

      {error ? (
        <div className="sdb__error">
          <Icon name="alert" size={14} /> {error}
          <button type="button" className="sdb__x" onClick={() => setError(null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ) : null}

      {selectedAll.length > 0 ? (
        <div className="sdb__selbar">
          <span>
            <strong>{selectedAll.length.toLocaleString()}</strong> selected
            {hiddenSelected > 0 ? <span className="ltool__dim"> ({hiddenSelected} hidden by filters)</span> : null}
          </span>
          <button className="lib__btn lib__btn--accent" onClick={() => void openPlaylistDialog()}>
            <Icon name="playlist" size={14} /> Save as YARG playlist
          </button>
          <button className="lib__btn" onClick={() => void exportCsv(true)}>
            <Icon name="file" size={14} /> Export CSV
          </button>
          <button
            className="lib__btn"
            title="Mark the selected songs as already synced, so they drop out of Not synced yet and Auto-sync. Nothing on disk changes."
            onClick={() => void window.api.songDbMarkSynced(selectedAll.map((r) => r.abs), 'manual')}
          >
            <Icon name="check" size={14} /> Mark as synced
          </button>
          {selectedAll.some((r) => r.syncedBy) ? (
            <button
              className="lib__btn"
              title="Forget that the selected songs were synced here"
              onClick={() => void window.api.songDbMarkSynced(selectedAll.map((r) => r.abs), null)}
            >
              Clear mark
            </button>
          ) : null}
          {noVideo.length ? (
            <button
              className="lib__btn"
              title="Search YouTube for the selected songs that have no video, download the ones you pick, then auto-sync them"
              onClick={() => setFind(noVideo.map((r) => ({ songAbs: r.abs, title: r.title, artist: r.artist, seconds: r.lengthSeconds })))}
            >
              <Icon name="search" size={14} /> Find videos ({noVideo.length})
            </button>
          ) : null}
          {selectedAll.some((r) => r.videoFile || loose[r.abs]) ? (
            <>
              <button
                className="lib__btn"
                disabled={!autoList.length}
                title="Auto-detect the delay for the selected songs that have a video; high confidence is saved for you"
                onClick={() => {
                  const keep = new Set(autoList.map((r) => r.abs))
                  const order = [...selected, ...selectedAll.filter((r) => !selected.includes(r))].filter((r) => keep.has(r.abs))
                  const sep = (p: string): string => (p.includes('\\') ? '\\' : '/')
                  setBatch(
                    order.map((r) => ({
                      songAbs: r.abs,
                      videoPath: r.videoFile ? `${r.abs}${sep(r.abs)}${r.videoFile}` : loose[r.abs],
                      title: r.title,
                      artist: r.artist
                    }))
                  )
                }}
              >
                <Icon name="lightbulb" size={14} /> Auto-sync ({autoList.length})
              </button>
              <label className="sdb__chk" title="Songs already synced in this app (auto-detect or by hand) are left out of Auto-sync">
                <input type="checkbox" checked={skipAuto} onChange={(e) => setSkipAuto(e.target.checked)} /> Skip songs already synced here
                {skipAuto && autoSkipped ? ` (${autoSkipped})` : ''}
              </label>
            </>
          ) : null}
          {selectedAll.length > 1 ? (
            <button
              className="lib__btn"
              title="Sync the selected songs one after another, in the order shown"
              onClick={() => {
                // Visible order first, then any selected songs hidden by filters.
                const order = [...selected, ...selectedAll.filter((r) => !selected.includes(r))]
                setSyncQueue(order.map((r) => ({ songAbs: r.abs, videoPath: r.videoFile ? null : loose[r.abs] ?? null })))
              }}
            >
              <Icon name="playlist" size={14} /> Sync videos ({selectedAll.length})
            </button>
          ) : null}
          {single ? (
            <>
              <button className="lib__btn" onClick={() => syncVideo(single)} title={`Sync video for ${stripTags(single.title)}`}>
                <Icon name="play" size={14} /> Sync video{selectedAll.length > 1 ? `: ${stripTags(single.title)}` : '…'}
              </button>
              <button className="lib__btn" onClick={() => window.api.songDbReveal(single.abs)}>
                <Icon name="external" size={14} /> Open folder
              </button>
              <button className="lib__btn" onClick={() => onReveal(single.rel)}>
                <Icon name="folder" size={14} /> Show in library
              </button>
            </>
          ) : null}
          <button className="lib__btn sdb__selclear" onClick={() => setSel(new Set())}>
            Clear
          </button>
        </div>
      ) : null}

      {rows === null ? (
        <div className="ltool__body">
          <p className="ltool__muted">Loading…</p>
        </div>
      ) : rows.length === 0 && !progress ? (
        <div className="ltool__body">
          <div className="ltool__empty">No songs found. Check your Songs folder in Settings, then Rescan.</div>
        </div>
      ) : (
        <div className="sdb__table">
          <div className="sdb__head">
            <label className="chk sdb__chk" title="Select all shown">
              <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} />
              <span className="chk__box">
                <Icon name="check" size={12} />
              </span>
            </label>
            <Th k="title" label="Title" className="sdb__c-title" />
            <Th k="artist" label="Artist" className="sdb__c-artist" />
            <Th k="album" label="Album" className="sdb__c-album" />
            <Th k="genre" label="Genre" className="sdb__c-genre" />
            <Th k="year" label="Year" className="sdb__c-year" />
            <Th k="charter" label="Charter" className="sdb__c-charter" />
            <Th k="length" label="Length" className="sdb__c-len" />
            <span className="sdb__th sdb__c-parts">Parts</span>
            <Th k="video" label="Video" className="sdb__c-video" />
            <Th k="added" label="Added" className="sdb__c-added" />
          </div>
          <div className="sdb__scroll" ref={scroller} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
            <div style={{ height: visible.length * ROW_H, position: 'relative' }}>
              {slice.map((r, i) => {
                const on = sel.has(r.abs)
                return (
                  <div
                    key={r.abs}
                    className={`sdb__tr ${on ? 'sdb__tr--on' : ''}`}
                    style={{ top: (first + i) * ROW_H, height: ROW_H }}
                    onClick={(e) => clickRow(e, r)}
                    onDoubleClick={() => window.api.songDbReveal(r.abs)}
                    title={r.abs}
                  >
                    <label className="chk sdb__chk" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={on} onChange={() => toggleRow(r)} />
                      <span className="chk__box">
                        <Icon name="check" size={12} />
                      </span>
                    </label>
                    <span className="sdb__td sdb__c-title">{stripTags(r.title) || r.folder}</span>
                    <span className="sdb__td sdb__c-artist">{stripTags(r.artist)}</span>
                    <span className="sdb__td sdb__c-album sdb__dim">{stripTags(r.album)}</span>
                    <span className="sdb__td sdb__c-genre sdb__dim">{r.genre}</span>
                    <span className="sdb__td sdb__c-year sdb__dim">{r.year ?? ''}</span>
                    <span className="sdb__td sdb__c-charter sdb__dim">{stripTags(r.charter)}</span>
                    <span className="sdb__td sdb__c-len sdb__dim">{formatLength(r.lengthSeconds)}</span>
                    <span className="sdb__td sdb__c-parts">
                      <PlInstruments difficulties={r.difficulties} />
                    </span>
                    <span className="sdb__td sdb__c-video">
                      {r.videoFile ? (
                        <span
                          className={`sdb__vid ${r.videoStartTime === null ? 'sdb__vid--warn' : ''}`}
                          title={`${r.videoCount > 1 ? `${r.videoCount} video files in this folder\n` : ''}${r.videoFile}${r.videoStartTime === null ? ' · no video_start_time yet' : ` · video_start_time = ${r.videoStartTime} ms`}`}
                        >
                          {r.videoFile.slice(r.videoFile.lastIndexOf('.') + 1).toUpperCase()}
                          {r.videoStartTime !== null ? ` ${r.videoStartTime} ms` : ' · no delay'}
                          {r.videoCount > 1 ? ` · ×${r.videoCount}` : ''}
                          {r.syncedBy ? (r.syncedBy === 'auto' ? ' · auto' : ' · by hand') : ''}
                        </span>
                      ) : loose[r.abs] ? (
                        <span className="sdb__vid sdb__vid--loose" title={`Matching video in your library:\n${loose[r.abs]}`}>
                          in library
                        </span>
                      ) : (
                        <span className="sdb__dim">–</span>
                      )}
                      {r.hasVenue ? (
                        <span className="sdb__dim" title="The chart has a VENUE track (lighting and camera cues)">
                          {' '}
                          · venue
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="ltool__iconbtn sdb__sync"
                        title="Sync video"
                        onClick={(e) => {
                          e.stopPropagation()
                          syncVideo(r)
                        }}
                      >
                        <Icon name="play" size={12} />
                      </button>
                    </span>
                    <span className="sdb__td sdb__c-added sdb__dim">{r.addedMs ? new Date(r.addedMs).toLocaleDateString() : ''}</span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {syncFor ? (
        <VideoSyncDialog
          songAbs={syncFor.songAbs}
          videoPath={syncFor.videoPath}
          onClose={() => {
            setSyncFor(null)
            void reload()
          }}
        />
      ) : null}

      {find ? (
        <FindVideosDialog
          songs={find}
          onClose={() => {
            setFind(null)
            void reload()
          }}
          onDone={(entries) => {
            setFind(null)
            setBatch(entries)
            void reload()
          }}
        />
      ) : null}

      {batch ? (
        <BatchSyncDialog
          items={batch}
          onClose={(msg) => {
            setBatch(null)
            if (msg) flash(msg)
            void reload()
          }}
          onReview={(q) => {
            setBatch(null)
            setSyncQueue(q)
          }}
        />
      ) : null}

      {syncQueue ? (
        <VideoSyncQueue
          items={syncQueue}
          onClose={(msg) => {
            setSyncQueue(null)
            if (msg) flash(msg)
            void reload()
          }}
        />
      ) : null}

      {plDialog ? (
        <div className="sdb__modal" onMouseDown={() => setPlDialog(null)}>
          <form
            className="sdb__dialog"
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              void savePlaylist()
            }}
          >
            <h3>Save as YARG playlist</h3>
            <p className="ltool__dim">
              {selectedAll.length} song{selectedAll.length === 1 ? '' : 's'}. Put the file in YARG's playlists folder, or anywhere and import it.
            </p>
            <label>
              Name
              <input autoFocus value={plDialog.name} onChange={(e) => setPlDialog({ ...plDialog, name: e.target.value })} />
            </label>
            <label>
              Author
              <input value={plDialog.author} onChange={(e) => setPlDialog({ ...plDialog, author: e.target.value })} />
            </label>
            <div className="sdb__dialogbtns">
              <button type="button" className="lib__btn" onClick={() => setPlDialog(null)}>
                Cancel
              </button>
              <button type="submit" className="lib__btn lib__btn--accent" disabled={!plDialog.name.trim()}>
                Save…
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  )
}
