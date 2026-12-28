// Wishlist (YARG additions): songs to find or have made. They tick themselves
// off when they turn up in the library.

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { MyInstrument, WishKind, WishRow } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { Icon } from './Icon'
import { ToolHead } from './SetlistsView'
import { ChartButton, InstrumentPicker } from './ChartButton'
import './SongDbView.css'
import './Albums.css'

type Filter = 'open' | 'find' | 'make' | 'chart' | 'done'
let memo: { filter: Filter; search: string } = { filter: 'open', search: '' }

const fits = (r: WishRow, f: Filter): boolean =>
  f === 'done' ? r.doneMs !== null : r.doneMs === null && (f === 'open' || (f === 'chart' ? r.charts.some((c) => c.plays) : r.kind === f))

/** Saves when you leave the field or press Enter. */
function Notes({ row, onSave }: { row: WishRow; onSave: (s: string) => void }): JSX.Element {
  const [v, setV] = useState(row.notes)
  useEffect(() => setV(row.notes), [row.notes])
  return (
    <input
      className="alb__notes"
      value={v}
      placeholder="Notes"
      aria-label={`Notes for ${row.title}`}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== row.notes && onSave(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}

export function WishlistView(): JSX.Element {
  const [rows, setRows] = useState<WishRow[] | null>(null)
  const [catalogReady, setCatalogReady] = useState(true)
  const [filter, setFilter] = useState<Filter>(memo.filter)
  const [search, setSearch] = useState(memo.search)
  const [adding, setAdding] = useState<{ artist: string; title: string; album: string; kind: WishKind } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [part, setPart] = useState<MyInstrument | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    memo = { filter, search }
  }, [filter, search])

  const flash = (s: string): void => {
    setNotice(s)
    window.setTimeout(() => setNotice((n) => (n === s ? null : n)), 4000)
  }
  const reload = useCallback(async () => {
    try {
      const r = await window.api.wishlistList()
      setRows(r.rows)
      setCatalogReady(r.catalogReady)
    } catch (e) {
      setError(userMsg(e))
    }
  }, [])
  useEffect(() => {
    const off = window.api.onSongDbChanged(() => void reload())
    let alive = true
    void (async () => {
      await reload()
      const r = await window.api.songDbScan(false).catch(() => null)
      if (alive && r && !r.skipped) await reload()
    })()
    return () => {
      alive = false
      off()
    }
  }, [reload])

  useEffect(() => void window.api.myInstrument().then(setPart), [])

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
      const hay = `${r.artist} ${r.title} ${r.album} ${r.notes}`.toLowerCase()
      return fits(r, filter) && words.every((w) => hay.includes(w))
    })
  }, [rows, filter, search])

  const chip = (f: Filter, label: string): JSX.Element => (
    <button type="button" className={`sdb__chip ${filter === f ? 'sdb__chip--on' : ''}`} onClick={() => setFilter(f)}>
      {label}
      <span className="sdb__chipn">{(rows ?? []).filter((r) => fits(r, f)).length}</span>
    </button>
  )
  const copy = async (): Promise<void> => {
    const text = visible.map((r) => `${r.artist} - ${r.title}${r.album ? ` (${r.album})` : ''}${r.part === 'any' ? '' : `, needs ${r.part}`}${r.notes ? ` [${r.notes}]` : ''}`).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      flash(`Copied ${visible.length} song${visible.length === 1 ? '' : 's'}`)
    } catch (e) {
      setError(userMsg(e))
    }
  }
  const open = (rows ?? []).filter((r) => r.doneMs === null).length

  return (
    <div className="ltool sdb alb">
      <ToolHead icon="list" color="var(--accent-2)" title="Wishlist" sub={rows ? `${open} song${open === 1 ? '' : 's'} wanted` : 'Loading…'}>
        {notice ? (
          <span className="stv__notice">
            <Icon name="check" size={12} /> {notice}
          </span>
        ) : null}
        <InstrumentPicker
          value={part}
          onChange={(i) => {
            setPart(i)
            void act(() => window.api.setMyInstrument(i))
          }}
        />
        <button type="button" className="lib__btn" onClick={() => setAdding(adding ? null : { artist: '', title: '', album: '', kind: 'find' })}>
          <Icon name="plus" size={14} /> Add song
        </button>
        <button type="button" className="lib__btn" disabled={!visible.length} title="Copy the songs shown as text, to paste to a charter" onClick={() => void copy()}>
          <Icon name="copy" size={14} /> Copy list
        </button>
        <button
          type="button"
          className="lib__btn"
          disabled={!visible.length}
          title="Save the songs shown as a spreadsheet"
          onClick={() =>
            void act(async () => {
              if (await window.api.wishlistExportCsv(visible.map((r) => r.id))) flash(`Exported ${visible.length} song${visible.length === 1 ? '' : 's'}`)
            })
          }
        >
          <Icon name="file" size={14} /> Export CSV
        </button>
      </ToolHead>

      <div className="sdb__filters">
        {adding ? (
          <form
            className="alb__add"
            onSubmit={(e) => {
              e.preventDefault()
              void act(async () => {
                const n = await window.api.wishlistAdd([adding])
                flash(n ? 'Added to your wishlist' : 'That song is already on your wishlist')
                if (n) setAdding({ ...adding, title: '' })
              })
            }}
          >
            <input autoFocus value={adding.artist} placeholder="Artist" aria-label="Artist" onChange={(e) => setAdding({ ...adding, artist: e.target.value })} />
            <input value={adding.title} placeholder="Song" aria-label="Song" onChange={(e) => setAdding({ ...adding, title: e.target.value })} />
            <input value={adding.album} placeholder="Album (optional)" aria-label="Album" onChange={(e) => setAdding({ ...adding, album: e.target.value })} />
            <select className="sdb__select" value={adding.kind} aria-label="Plan" onChange={(e) => setAdding({ ...adding, kind: e.target.value as WishKind })}>
              <option value="find">Find</option>
              <option value="make">Get made</option>
            </select>
            <button type="submit" className="lib__btn lib__btn--accent" disabled={!adding.artist.trim() || !adding.title.trim()}>
              Add
            </button>
          </form>
        ) : null}
        <div className="sdb__search">
          <Icon name="search" size={14} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search your wishlist" aria-label="Search your wishlist" spellCheck={false} />
          {search ? (
            <button type="button" className="sdb__x" aria-label="Clear search" onClick={() => setSearch('')}>
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
        <div className="sdb__row">
          {chip('open', 'All wanted')}
          {chip('find', 'Find')}
          {chip('make', 'Get made')}
          {chip('chart', 'Chart available')}
          {chip('done', 'Done')}
          {filter === 'done' && visible.length ? (
            <button type="button" className="sdb__clear" onClick={() => void act(() => window.api.wishlistRemove(visible.map((r) => r.id)))}>
              Remove {visible.length} done
            </button>
          ) : null}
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

      <div className="alb__tracks">
        {rows && !visible.length ? (
          <div className="ltool__empty">
            <p>{rows.length ? 'Nothing here with these filters.' : 'Your wishlist is empty. Open an album under Albums to add the songs you’re missing, or use Add song.'}</p>
          </div>
        ) : null}
        {visible.map((r) => (
          <div key={r.id} className="alb__wish">
            <span className="alb__name">
              <span className="alb__title" title={r.title}>{r.title}</span>
              <span className="sdb__dim alb__by">
                {r.artist}
                {r.album ? ` · ${r.album}` : ''}
                {r.part === 'any' ? '' : ` · needs ${r.part}`}
              </span>
            </span>
            <select
              className="sdb__select"
              value={r.kind}
              aria-label={`Plan for ${r.title}`}
              onChange={(e) => void act(() => window.api.wishlistUpdate(r.id, { kind: e.target.value as WishKind }))}
            >
              <option value="find">Find</option>
              <option value="make">Get made</option>
            </select>
            <Notes row={r} onSave={(notes) => void act(() => window.api.wishlistUpdate(r.id, { notes }))} />
            <span className="alb__state">
              {r.doneMs !== null ? (
                <span className="sdb__vid" title={r.doneAbs ?? undefined}>{r.doneAbs ? 'In your library' : 'Done'}</span>
              ) : !catalogReady ? null : r.charts.some((c) => c.plays) ? (
                <span className="alb__other">Chart available</span>
              ) : (
                <span className="sdb__dim">{r.charts.length ? `Charts have no ${r.part}` : 'No chart found'}</span>
              )}
            </span>
            <span className="alb__acts">
              {r.doneMs === null ? <ChartButton charts={r.charts} artist={r.artist} title={r.title} /> : null}
              {r.doneMs === null ? (
                <button type="button" className="ltool__iconbtn" title="Mark as done" aria-label={`Mark ${r.title} as done`} onClick={() => void act(() => window.api.wishlistUpdate(r.id, { done: true }))}>
                  <Icon name="check" size={13} />
                </button>
              ) : (
                <button type="button" className="sdb__clear" onClick={() => void act(() => window.api.wishlistUpdate(r.id, { done: false }))}>
                  Still want it
                </button>
              )}
              <button type="button" className="ltool__iconbtn" title="Remove from wishlist" aria-label={`Remove ${r.title}`} onClick={() => void act(() => window.api.wishlistRemove([r.id]))}>
                <Icon name="trash" size={13} />
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
