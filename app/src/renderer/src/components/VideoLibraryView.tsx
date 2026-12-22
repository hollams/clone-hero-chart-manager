// Video library (YARG additions): your folders of loose song videos, matched
// to charted songs. "Ready to sync" videos open straight in the video sync
// tool; "No chart yet" works as a wishlist with a one-click chart search.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { VideoLibRow } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { useStore } from '../store'
import { stripTags } from '../utils'
import { Icon } from './Icon'
import { ToolHead } from './SetlistsView'
import { SongPicker } from './SongPicker'
import { VideoSyncDialog, VideoSyncQueue, type SyncQueueItem } from './VideoSyncDialog'
import { BatchSyncDialog, type BatchEntry } from './BatchSyncDialog'
import './SongDbView.css'

type Filter = 'all' | 'ready' | 'hasVideo' | 'noChart'
type SortKey = 'artist' | 'title' | 'quality' | 'size' | 'added' | 'chart'

const ROW_H = 38

let memo: { search: string; filter: Filter; sort: SortKey; asc: boolean } = {
  search: '',
  filter: 'ready',
  sort: 'artist',
  asc: true
}

function sizeStr(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`
  return `${Math.round(b / 1e6)} MB`
}

function qualityNum(q: string): number {
  return parseInt(q, 10) || 0
}

function cmp(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true })
}

function status(v: VideoLibRow): Filter {
  if (!v.match) return 'noChart'
  return v.match.hasVideo ? 'hasVideo' : 'ready'
}

export function VideoLibraryView(): JSX.Element {
  const [rows, setRows] = useState<VideoLibRow[] | null>(null)
  const [folders, setFolders] = useState<string[]>([])
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [search, setSearch] = useState(memo.search)
  const [filter, setFilter] = useState<Filter>(memo.filter)
  const [sort, setSort] = useState<SortKey>(memo.sort)
  const [asc, setAsc] = useState(memo.asc)
  const [sync, setSync] = useState<{ songAbs: string; videoPath: string } | null>(null)
  const [matching, setMatching] = useState<VideoLibRow | null>(null)
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[] | null>(null)
  const [batch, setBatch] = useState<BatchEntry[] | null>(null)
  useEffect(() => {
    memo = { search, filter, sort, asc }
  }, [search, filter, sort, asc])

  const flash = (s: string): void => {
    setNotice(s)
    window.setTimeout(() => setNotice((n) => (n === s ? null : n)), 4000)
  }

  const reload = useCallback(async () => {
    try {
      const [list, f] = await Promise.all([window.api.videoLibList(), window.api.videoLibFolders()])
      setRows(list)
      setFolders(f)
    } catch (e) {
      setError(userMsg(e))
    }
  }, [])

  const scan = useCallback(async () => {
    setScanning(true)
    setError(null)
    try {
      // Matching uses the song database, so bring it up to date first (quick when nothing changed).
      await window.api.songDbScan(false).catch(() => null)
      const r = await window.api.videoLibScan()
      await reload()
      flash(`Found ${r.total} videos`)
    } catch (e) {
      setError(userMsg(e))
    } finally {
      setScanning(false)
    }
  }, [reload])

  useEffect(() => {
    const off = window.api.onSongDbChanged(() => void reload())
    void (async () => {
      const last = await window.api.videoLibLastScan()
      if (last) await reload()
      await scan()
    })()
    return off
  }, [reload, scan])

  const counts = useMemo(() => {
    const c = { all: 0, ready: 0, hasVideo: 0, noChart: 0 }
    for (const v of rows ?? []) {
      c.all++
      c[status(v)]++
    }
    return c
  }, [rows])

  const visible = useMemo(() => {
    if (!rows) return []
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    const out = rows.filter((v) => {
      if (filter !== 'all' && status(v) !== filter) return false
      if (words.length) {
        const hay = `${v.file} ${v.match ? `${stripTags(v.match.artist)} ${stripTags(v.match.title)}` : ''}`.toLowerCase()
        for (const w of words) if (!hay.includes(w)) return false
      }
      return true
    })
    const val = (v: VideoLibRow): string | number => {
      switch (sort) {
        case 'artist':
          return v.artist || '\uffff'
        case 'title':
          return v.title
        case 'quality':
          return qualityNum(v.quality)
        case 'size':
          return v.size
        case 'added':
          return v.mtimeMs
        case 'chart':
          return v.match ? `${stripTags(v.match.artist)} ${stripTags(v.match.title)}` : '\uffff'
      }
    }
    out.sort((a, b) => {
      const c = cmp(val(a), val(b)) || cmp(a.file, b.file)
      return asc ? c : -c
    })
    return out
  }, [rows, search, filter, sort, asc])

  // Virtual list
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
  }, [search, filter])
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 8)
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + 8)

  const headerSort = (k: SortKey): void => {
    if (sort === k) setAsc(!asc)
    else {
      setSort(k)
      setAsc(!(k === 'quality' || k === 'size' || k === 'added'))
    }
  }
  const Th = ({ k, label, className }: { k: SortKey; label: string; className?: string }): JSX.Element => (
    <button type="button" className={`sdb__th ${className ?? ''} ${sort === k ? 'sdb__th--on' : ''}`} onClick={() => headerSort(k)}>
      {label}
      {sort === k ? <span className="sdb__arrow">{asc ? '▲' : '▼'}</span> : null}
    </button>
  )

  const searchCharts = (v: VideoLibRow): void => {
    const term = v.artist ? `${v.artist} ${v.title}` : v.title
    const st = useStore.getState()
    st.setShowLibrary(false)
    void st.pickSearch(term)
  }

  const setMatch = async (v: VideoLibRow, songAbs: string | null): Promise<void> => {
    try {
      await window.api.videoLibSetMatch(v.path, songAbs)
      setMatching(null)
      await reload()
    } catch (e) {
      setError(userMsg(e))
    }
  }

  const chip = (f: Filter, label: string, title?: string): JSX.Element => (
    <button type="button" className={`sdb__chip ${filter === f ? 'sdb__chip--on' : ''}`} onClick={() => setFilter(f)} title={title}>
      {label}
      <span className="sdb__chipn">{counts[f]}</span>
    </button>
  )

  return (
    <div className="ltool sdb vlib">
      <ToolHead icon="play" color="var(--accent-2)" title="Video library" sub={rows ? `${rows.length} videos in ${folders.length} folder${folders.length === 1 ? '' : 's'}` : 'Scanning…'}>
        {notice ? (
          <span className="stv__notice">
            <Icon name="check" size={12} /> {notice}
          </span>
        ) : null}
        {scanning ? <span className="sdb__progress">Scanning…</span> : null}
        <button className="lib__btn" disabled={scanning} onClick={() => void scan()}>
          <Icon name="refresh" size={14} /> Rescan
        </button>
      </ToolHead>

      <div className="sdb__filters">
        <div className="sdb__row vlib__folders">
          <span className="ltool__label">Folders</span>
          {folders.map((f) => (
            <span key={f} className="vlib__folder" title={f}>
              <Icon name="folder" size={12} /> {f}
              <button
                type="button"
                className="sdb__x"
                title="Stop using this folder"
                onClick={async () => {
                  setFolders(await window.api.videoLibRemoveFolder(f))
                  void scan()
                }}
              >
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="sdb__clear"
            onClick={async () => {
              const before = folders.length
              const f = await window.api.videoLibAddFolder()
              setFolders(f)
              if (f.length !== before) void scan()
            }}
          >
            + Add folder
          </button>
        </div>
        <div className="sdb__search">
          <Icon name="search" size={14} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search video names and matched songs" spellCheck={false} />
          {search ? (
            <button type="button" className="sdb__x" onClick={() => setSearch('')}>
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
        <div className="sdb__row">
          {chip('ready', 'Ready to sync', 'Matches a charted song that has no video yet')}
          {chip('hasVideo', 'Song already has a video')}
          {chip('noChart', 'No chart yet', 'No matching charted song — search for a chart')}
          {chip('all', 'All')}
          <span className="sdb__count">{visible.length} shown</span>
          {visible.some((v) => v.match && !v.match.hasVideo) ? (
            <button
              type="button"
              className="lib__btn"
              title="Auto-detect the delay for every song shown that has no video yet; high confidence is saved for you"
              onClick={() => {
                const seen = new Set<string>()
                const items: BatchEntry[] = []
                for (const v of visible) {
                  if (!v.match || v.match.hasVideo || seen.has(v.match.abs)) continue
                  seen.add(v.match.abs)
                  items.push({ songAbs: v.match.abs, videoPath: v.path, title: v.match.title, artist: v.match.artist })
                }
                setBatch(items)
              }}
            >
              <Icon name="lightbulb" size={14} /> Auto-sync ({new Set(visible.filter((v) => v.match && !v.match.hasVideo).map((v) => v.match!.abs)).size})
            </button>
          ) : null}
          {visible.some((v) => v.match) ? (
            <button
              type="button"
              className="lib__btn lib__btn--accent"
              title="Sync every matched video shown here, one after another"
              onClick={() => {
                const seen = new Set<string>()
                const items: SyncQueueItem[] = []
                for (const v of visible) {
                  if (!v.match || seen.has(v.match.abs)) continue
                  seen.add(v.match.abs)
                  items.push({ songAbs: v.match.abs, videoPath: v.path })
                }
                setSyncQueue(items)
              }}
            >
              <Icon name="playlist" size={14} /> Sync all ({new Set(visible.filter((v) => v.match).map((v) => v.match!.abs)).size})
            </button>
          ) : null}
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

      {rows === null ? (
        <div className="ltool__body">
          <p className="ltool__muted">Loading…</p>
        </div>
      ) : !folders.length ? (
        <div className="ltool__body">
          <div className="ltool__empty">Add the folder where you keep song videos to get started.</div>
        </div>
      ) : (
        <div className="sdb__table">
          <div className="sdb__head vlib__grid">
            <Th k="artist" label="Artist" />
            <Th k="title" label="Title" />
            <Th k="quality" label="Quality" />
            <Th k="size" label="Size" />
            <Th k="chart" label="Charted song" />
            <span className="sdb__th">Actions</span>
          </div>
          <div className="sdb__scroll" ref={scroller} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
            <div style={{ height: visible.length * ROW_H, position: 'relative' }}>
              {visible.slice(first, last).map((v, i) => {
                const st = status(v)
                return (
                  <div
                    key={v.path}
                    className="sdb__tr vlib__grid"
                    style={{ top: (first + i) * ROW_H, height: ROW_H }}
                    title={v.file}
                    onDoubleClick={() => {
                      if (v.match) setSync({ songAbs: v.match.abs, videoPath: v.path })
                      else window.api.videoLibOpen(v.path)
                    }}
                  >
                    <span className="sdb__td">{v.artist || <span className="sdb__dim">—</span>}</span>
                    <span className="sdb__td sdb__c-title">{v.title}</span>
                    <span className="sdb__td sdb__dim">{v.quality}</span>
                    <span className="sdb__td sdb__dim">{sizeStr(v.size)}</span>
                    <span className="sdb__td">
                      {v.match ? (
                        <span className="vlib__match">
                          <span className={`sdb__vid ${st === 'ready' ? 'sdb__vid--warn' : ''}`}>
                            {st === 'ready' ? 'needs video' : v.match.videoStartTime !== null ? 'has video' : 'has video'}
                          </span>
                          <span className="vlib__mtitle">
                            {stripTags(v.match.title)} <span className="sdb__dim">· {stripTags(v.match.artist)}</span>
                          </span>
                          {v.manual ? <span className="sdb__dim" title="Matched by hand">✎</span> : null}
                        </span>
                      ) : (
                        <span className="sdb__dim">{v.noChart ? 'No chart (set by you)' : 'No chart found'}</span>
                      )}
                    </span>
                    <span className="vlib__acts">
                      {v.match ? (
                        <button type="button" className="lib__btn vlib__sync" onClick={() => setSync({ songAbs: v.match!.abs, videoPath: v.path })}>
                          <Icon name="play" size={12} /> Sync
                        </button>
                      ) : (
                        <button type="button" className="lib__btn vlib__sync" onClick={() => searchCharts(v)} title="Search for a chart of this song">
                          <Icon name="search" size={12} /> Find chart
                        </button>
                      )}
                      <button type="button" className="ltool__iconbtn" title="Match to a song…" onClick={() => setMatching(v)}>
                        <Icon name="link" size={13} />
                      </button>
                      <button type="button" className="ltool__iconbtn" title="Play in your video player" onClick={() => window.api.videoLibOpen(v.path)}>
                        <Icon name="external" size={13} />
                      </button>
                      <button type="button" className="ltool__iconbtn" title="Show in folder" onClick={() => window.api.videoLibShow(v.path)}>
                        <Icon name="folder" size={13} />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {matching ? (
        <SongPicker
          title={`Match "${matching.file}"`}
          initialQuery={matching.artist ? `${matching.artist} ${matching.title}` : matching.title}
          onPick={(s) => void setMatch(matching, s.abs)}
          onClose={() => setMatching(null)}
          extra={
            <>
              <button type="button" className="lib__btn" onClick={() => void setMatch(matching, '')}>
                No chart for this video
              </button>
              {matching.manual ? (
                <button type="button" className="lib__btn" onClick={() => void setMatch(matching, null)}>
                  Back to automatic matching
                </button>
              ) : null}
            </>
          }
        />
      ) : null}

      {batch ? (
        <BatchSyncDialog
          items={batch}
          onClose={() => {
            setBatch(null)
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
          onClose={() => {
            setSyncQueue(null)
            void reload()
          }}
        />
      ) : null}

      {sync ? (
        <VideoSyncDialog
          songAbs={sync.songAbs}
          videoPath={sync.videoPath}
          onClose={() => {
            setSync(null)
            void reload()
          }}
        />
      ) : null}
    </div>
  )
}
