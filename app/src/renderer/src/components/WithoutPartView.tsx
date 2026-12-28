// Songs you only have without your instrument (YARG additions), and the charts
// that do have it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MyInstrument, PartSong } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { Icon } from './Icon'
import { ToolHead } from './SetlistsView'
import { ChartButton, InstrumentPicker } from './ChartButton'
import './SongDbView.css'
import './Albums.css'

type Filter = 'chart' | 'none' | 'all'
let memo: { filter: Filter; search: string } = { filter: 'chart', search: '' }

const ROW_H = 50
const fits = (r: PartSong, f: Filter): boolean => f === 'all' || (f === 'chart') === r.charts.length > 0

export function WithoutPartView(): JSX.Element {
  const [rows, setRows] = useState<PartSong[] | null>(null)
  const [catalogReady, setCatalogReady] = useState(true)
  const [part, setPart] = useState<MyInstrument | null>(null)
  const [filter, setFilter] = useState<Filter>(memo.filter)
  const [search, setSearch] = useState(memo.search)
  const [error, setError] = useState<string | null>(null)
  /** Only the latest request may change the screen. */
  const turn = useRef(0)
  useEffect(() => {
    memo = { filter, search }
  }, [filter, search])

  const reload = useCallback(async () => {
    const mine = ++turn.current
    try {
      const r = await window.api.songsWithoutPart()
      if (turn.current !== mine) return
      setRows(r.rows)
      setCatalogReady(r.catalogReady)
    } catch (e) {
      if (turn.current === mine) setError(userMsg(e))
    }
  }, [])
  useEffect(() => {
    const off = window.api.onSongDbChanged(() => void reload())
    let alive = true
    void window.api.myInstrument().then(setPart)
    void (async () => {
      await reload()
      const r = await window.api.songDbScan(false).catch(() => null)
      if (alive && r && !r.skipped && r.added + r.updated + r.removed > 0) await reload()
    })()
    return () => {
      alive = false
      turn.current++
      off()
    }
  }, [reload])

  const act = async (job: () => Promise<unknown>): Promise<void> => {
    try {
      await job()
      await reload()
    } catch (e) {
      setError(userMsg(e))
    }
  }

  const visible = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    return (rows ?? []).filter((r) => {
      const hay = `${r.artist} ${r.title} ${r.album}`.toLowerCase()
      return fits(r, filter) && words.every((w) => hay.includes(w))
    })
  }, [rows, filter, search])

  // Only the rows in view are drawn; for some instruments there are thousands.
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(600)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const toTop = (): void => scroller.current?.scrollTo({ top: 0 })
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 6)
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + 6)

  const name = part && part !== 'any' ? part : 'your part'
  const chip = (f: Filter, label: string): JSX.Element => (
    <button
      type="button"
      className={`sdb__chip ${filter === f ? 'sdb__chip--on' : ''}`}
      onClick={() => {
        setFilter(f)
        toTop()
      }}
    >
      {label}
      <span className="sdb__chipn">{(rows ?? []).filter((r) => fits(r, f)).length}</span>
    </button>
  )

  return (
    <div className="ltool sdb alb">
      <ToolHead
        icon="levels"
        color="var(--accent-2)"
        title={`Without ${name}`}
        sub={!rows ? 'Loading…' : `${rows.length} song${rows.length === 1 ? '' : 's'} you only have without ${name}`}
      >
        <InstrumentPicker
          value={part}
          onChange={(i) => {
            setPart(i)
            setRows(null)
            toTop()
            void act(() => window.api.setMyInstrument(i))
          }}
        />
      </ToolHead>

      <div className="sdb__filters">
        <div className="sdb__search">
          <Icon name="search" size={14} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              toTop()
            }}
            placeholder="Search these songs"
            aria-label="Search these songs"
            spellCheck={false}
          />
          {search ? (
            <button type="button" className="sdb__x" aria-label="Clear search" onClick={() => setSearch('')}>
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
        <div className="sdb__row">
          {chip('chart', 'Chart available')}
          {chip('none', 'No chart')}
          {chip('all', 'All')}
          <span className="sdb__count">{visible.length} shown</span>
        </div>
        {!catalogReady ? <div className="ltool__muted">The chart catalog is still downloading, so available charts aren't shown yet.</div> : null}
      </div>

      {error ? (
        <div className="sdb__error" role="alert">
          <Icon name="alert" size={14} /> {error}
          <button type="button" className="sdb__x" aria-label="Dismiss" onClick={() => setError(null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ) : null}

      <div className="alb__tracks" ref={scroller} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        {rows && !visible.length ? (
          <div className="ltool__empty">
            <p>{part === 'any' ? 'Choose an instrument above to see the songs that don’t have it.' : rows.length ? 'Nothing here with these filters.' : `All your songs have ${name}.`}</p>
          </div>
        ) : null}
        <div style={{ flex: 'none', height: visible.length * ROW_H, position: 'relative' }}>
          {visible.slice(first, last).map((r, i) => (
            <div key={r.abs} className="alb__wish alb__part" style={{ top: (first + i) * ROW_H, height: ROW_H }}>
              <span className="alb__name">
                <span className="alb__title" title={r.abs}>{r.title}</span>
                <span className="sdb__dim alb__by">
                  {r.artist}
                  {r.album ? ` · ${r.album}` : ''}
                </span>
              </span>
              <span className="alb__state">
                {!catalogReady ? null : r.sameCharter ? (
                  <span className="sdb__dim" title="The chart site lists the part, but this may be the chart you already have">
                    By the same charter
                  </span>
                ) : r.charts.length ? (
                  <span className="alb__other">Chart with {name}</span>
                ) : (
                  <span className="sdb__dim">{r.otherCharts ? `Charts have no ${name}` : 'No chart found'}</span>
                )}
              </span>
              <span className="alb__acts">
                <ChartButton charts={r.charts} artist={r.artist} title={r.title} />
                {r.wishId !== null ? (
                  <button type="button" className="lib__btn alb__act" title="Take it off your wishlist" onClick={() => void act(() => window.api.wishlistRemove([r.wishId as number]))}>
                    <Icon name="check" size={12} /> On wishlist
                  </button>
                ) : (
                  <button
                    type="button"
                    className="lib__btn alb__act"
                    onClick={() =>
                      void act(() => window.api.wishlistAdd([{ artist: r.artist, title: r.title, album: r.album, kind: r.charts.length || !catalogReady ? 'find' : 'make' }]))
                    }
                  >
                    <Icon name="plus" size={12} /> Wishlist
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
