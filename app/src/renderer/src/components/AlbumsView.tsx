// Albums (YARG additions): pick an album, see which of its songs you have, and
// download the missing ones or put them on the wishlist.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MyInstrument, AlbumCandidate, AlbumDetail, AlbumEdition, AlbumTrackRow, OwnedAlbum } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { Icon } from './Icon'
import { ToolHead } from './SetlistsView'
import { ChartButton, InstrumentPicker } from './ChartButton'
import './SongDbView.css'
import './Albums.css'

type Filter = 'all' | 'missing' | 'complete' | 'unchecked'
type SortKey = 'artist' | 'album' | 'year' | 'songs'

const ROW_H = 38

/** One step back inside Albums, for Esc, Alt+Left and the mouse's back button.
 *  Null on the album list, where those keys keep their usual meaning. */
export const albumsBack: { current: (() => void) | null } = { current: null }

/** Where you were, kept while you look at another tool or the search. */
let memo: { search: string; filter: Filter; sort: SortKey; asc: boolean; open: { id: string; key: string | null } | null } = {
  search: '',
  filter: 'all',
  sort: 'songs',
  asc: false,
  open: null
}

const stateOf = (a: OwnedAlbum): Filter => (!a.checked ? 'unchecked' : a.checked.have >= a.checked.total ? 'complete' : 'missing')
const time = (s: number | null): string => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '')

const isMissing = (t: AlbumTrackRow): boolean => t.status === 'missing' || t.status === 'nopart'

function missingText(t: AlbumTrackRow, d: AlbumDetail): string {
  const have = t.status === 'nopart' ? `Have it, no ${d.instrument}` : 'Missing'
  if (!d.catalogReady) return have
  if (t.charts.some((c) => c.plays)) return `${have}${t.status === 'nopart' ? '; chart available' : ', chart available'}`
  if (t.status === 'nopart') return have
  return t.charts.length ? `Missing, charts have no ${d.instrument}` : 'Missing, no chart found'
}

function summary(tracks: AlbumTrackRow[], part: MyInstrument): string {
  const real = tracks.filter((t) => t.status !== 'ignored')
  const have = real.filter((t) => !isMissing(t)).length
  const bare = real.filter((t) => t.status === 'nopart').length
  const other = real.filter((t) => t.status === 'other').length
  return `${have} of ${real.length}${other ? `, ${other} from other albums` : ''}${bare ? `, ${bare} without ${part}` : ''}`
}

function editionLabel(e: AlbumEdition): string {
  return [e.date.slice(0, 4) || 'No date', `${e.tracks} tracks`, e.note || (/deluxe|edition|bonus|remaster/i.test(e.title) ? e.title : ''), e.format, e.country]
    .filter(Boolean)
    .join(' · ')
}

function Candidates({ list, onPick }: { list: AlbumCandidate[]; onPick: (c: AlbumCandidate) => void }): JSX.Element {
  return (
    <div className="alb__cands">
      {list.map((c) => (
        <button key={c.id} type="button" className="alb__cand" onClick={() => onPick(c)}>
          <span className="alb__candname">{c.title}</span>
          <span className="sdb__dim">{c.artist}</span>
          <span className="sdb__dim alb__candinfo">{[c.year, ...(c.kinds.length ? c.kinds : [c.type])].filter(Boolean).join(' · ')}</span>
        </button>
      ))}
    </div>
  )
}

export function AlbumsView(): JSX.Element {
  const [albums, setAlbums] = useState<OwnedAlbum[] | null>(null)
  const [search, setSearch] = useState(memo.search)
  const [filter, setFilter] = useState<Filter>(memo.filter)
  const [sort, setSort] = useState<SortKey>(memo.sort)
  const [asc, setAsc] = useState(memo.asc)
  const [detail, setDetail] = useState<AlbumDetail | null>(null)
  /** Choices to pick from: for one of your albums, or an online search. */
  const [pick, setPick] = useState<{ title: string; key: string | null; list: AlbumCandidate[] } | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [part, setPart] = useState<MyInstrument | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Only the latest request may change the screen. */
  const turn = useRef(0)
  const shown = useRef<AlbumDetail | null>(null)

  useEffect(() => {
    memo = { ...memo, search, filter, sort, asc }
  }, [search, filter, sort, asc])
  const show = useCallback((d: AlbumDetail | null): void => {
    shown.current = d
    memo.open = d ? { id: d.id, key: d.key } : null
    setDetail(d)
  }, [])

  const flash = (s: string): void => {
    setNotice(s)
    window.setTimeout(() => setNotice((n) => (n === s ? null : n)), 4000)
  }

  const reload = useCallback(async () => {
    try {
      setAlbums(await window.api.albumsList())
      const cur = shown.current
      if (!cur) return
      const mine = turn.current
      const fresh = await window.api.albumsRefresh(cur.id, cur.key)
      if (fresh && turn.current === mine && shown.current?.id === cur.id) show(fresh)
    } catch (e) {
      setError(userMsg(e))
    }
  }, [show])

  useEffect(() => {
    const off = window.api.onSongDbChanged(() => void reload())
    let alive = true
    void (async () => {
      const at = memo.open
      if (at) {
        const d = await window.api.albumsRefresh(at.id, at.key).catch(() => null)
        if (d && alive && turn.current === 0) show(d)
      }
      await reload()
      const r = await window.api.songDbScan(false).catch(() => null)
      if (alive && r && !r.skipped && r.added + r.updated + r.removed > 0) await reload()
    })()
    return () => {
      alive = false
      off()
    }
  }, [reload, show])

  useEffect(() => void window.api.myInstrument().then(setPart), [])
  const changePart = async (i: MyInstrument): Promise<void> => {
    setPart(i)
    await window.api.setMyInstrument(i)
    await reload()
  }

  /** Runs a lookup; a newer one, or Back, makes its result irrelevant. */
  const run = async (what: string, job: () => Promise<() => void>): Promise<void> => {
    const mine = ++turn.current
    window.api.albumsCancel()
    setLoading(what)
    setError(null)
    try {
      const apply = await job()
      if (turn.current === mine) apply()
    } catch (e) {
      if (turn.current === mine) setError(userMsg(e))
    } finally {
      if (turn.current === mine) setLoading(null)
    }
  }
  const back = (): void => {
    turn.current++
    window.api.albumsCancel()
    setLoading(null)
    setError(null)
    // Cancelling a lookup stays where it was started.
    if (loading && (pick || detail)) return
    if (pick && detail) return setPick(null)
    setPick(null)
    show(null)
    void reload()
  }
  const canBack = !!(detail || pick || loading)
  useEffect(() => {
    albumsBack.current = canBack ? back : null
    return () => {
      albumsBack.current = null
    }
  })

  const open = (a: OwnedAlbum): void =>
    void run(`Looking up ${a.album}`, async () => {
      const r = await window.api.albumsOpen(a.key)
      return () => {
        if (r.detail) show(r.detail)
        else setPick({ title: `${a.artist} – ${a.album}`, key: a.key, list: r.candidates })
      }
    })
  const choose = (c: AlbumCandidate): void =>
    void run(`Looking up ${c.title}`, async () => {
      const d = await window.api.albumsPick(c, pick?.key ?? null)
      return () => {
        setPick(null)
        show(d)
      }
    })
  const searchOnline = (): void =>
    void run(`Searching for ${search.trim()}`, async () => {
      const list = await window.api.albumsSearch(search)
      return () => setPick({ title: `Albums matching “${search.trim()}”`, key: null, list })
    })
  const changeAlbum = (d: AlbumDetail): void =>
    void run('Finding other albums', async () => {
      const list = d.key ? await window.api.albumsChoices(d.key) : await window.api.albumsSearch(`${d.artist} ${d.title}`)
      return () => setPick({ title: `${d.artist} – ${d.title}`, key: d.key, list: list.filter((c) => c.id !== d.id) })
    })
  const changeEdition = (d: AlbumDetail, id: string): void =>
    void run('Loading that edition', async () => {
      const n = await window.api.albumsSetEdition(d.id, id, d.key)
      return () => show(n)
    })

  const mark = async (d: AlbumDetail, t: AlbumTrackRow, m: 'have' | 'ignore' | null): Promise<void> => {
    try {
      await window.api.albumsMark(d.id, t.key, m)
      await reload()
    } catch (e) {
      setError(userMsg(e))
    }
  }
  const wish = async (d: AlbumDetail, tracks: AlbumTrackRow[]): Promise<void> => {
    try {
      const n = await window.api.wishlistAdd(
        tracks.map((t) => ({ artist: t.artist || d.artist, title: t.title, album: d.title, kind: t.charts.some((c) => c.plays) || !d.catalogReady ? 'find' : 'make' }))
      )
      flash(n === 1 ? 'Added to your wishlist' : `Added ${n} songs to your wishlist`)
      await reload()
    } catch (e) {
      setError(userMsg(e))
    }
  }
  const unwish = async (id: number): Promise<void> => {
    try {
      await window.api.wishlistRemove([id])
      await reload()
    } catch (e) {
      setError(userMsg(e))
    }
  }

  // ── Your albums ──
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, missing: 0, complete: 0, unchecked: 0 }
    for (const a of albums ?? []) {
      c.all++
      c[stateOf(a)]++
    }
    return c
  }, [albums])
  const visible = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    const out = (albums ?? []).filter((a) => {
      if (filter !== 'all' && stateOf(a) !== filter) return false
      const hay = `${a.artist} ${a.album}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    const text = (x: string, y: string): number => x.localeCompare(y, undefined, { sensitivity: 'base', numeric: true })
    out.sort((a, b) => {
      const c =
        sort === 'artist' ? text(a.artist, b.artist)
        : sort === 'album' ? text(a.album, b.album)
        : sort === 'year' ? (a.year ?? 0) - (b.year ?? 0)
        : a.songs - b.songs
      return (asc ? c : -c) || text(a.artist, b.artist) || text(a.album, b.album)
    })
    return out
  }, [albums, search, filter, sort, asc])

  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(600)
  const listShown = !detail && !pick && !loading && albums !== null
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    // The list is drawn anew after closing an album; go back to where it was.
    el.scrollTop = scrollTop
    return () => ro.disconnect()
  }, [listShown])
  const toTop = (): void => {
    setScrollTop(0)
    scroller.current?.scrollTo({ top: 0 })
  }
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 8)
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + 8)
  const th = (k: SortKey, label: string): JSX.Element => (
    <button
      type="button"
      className={`sdb__th ${sort === k ? 'sdb__th--on' : ''}`}
      onClick={() => {
        if (sort === k) setAsc(!asc)
        else {
          setSort(k)
          setAsc(k === 'artist' || k === 'album')
        }
      }}
    >
      {label}
      {sort === k ? <span className="sdb__arrow">{asc ? '▲' : '▼'}</span> : null}
    </button>
  )
  const chip = (f: Filter, label: string, title?: string): JSX.Element => (
    <button
      type="button"
      className={`sdb__chip ${filter === f ? 'sdb__chip--on' : ''}`}
      title={title}
      onClick={() => {
        setFilter(f)
        toTop()
      }}
    >
      {label}
      <span className="sdb__chipn">{counts[f]}</span>
    </button>
  )

  const sub = loading ? `${loading}…` : pick ? 'Which album is it?' : detail ? `${detail.artist}${detail.year ? ` · ${detail.year}` : ''}` : albums ? `${albums.length} albums in your library` : 'Loading…'
  const missing = detail?.tracks.filter(isMissing) ?? []
  const toWish = missing.filter((t) => t.wishId === null)
  const discs = new Set(detail?.tracks.map((t) => t.disc)).size > 1

  return (
    <div className="ltool sdb alb">
      <ToolHead
        icon="cards"
        color="var(--accent-2)"
        title={pick ? pick.title : detail && !loading ? detail.title : 'Albums'}
        sub={sub}
        back={
          canBack ? (
            <button type="button" className="lib__btn alb__back" title="Esc, or your mouse's back button" onClick={back}>
              <Icon name={loading ? 'close' : 'chevronLeft'} size={14} /> {loading ? 'Cancel' : detail && pick ? 'Back to the album' : 'All albums'}
            </button>
          ) : null
        }
      >
        {notice ? (
          <span className="stv__notice">
            <Icon name="check" size={12} /> {notice}
          </span>
        ) : null}
        <InstrumentPicker value={part} onChange={(i) => void changePart(i)} />
      </ToolHead>

      {error ? (
        <div className="sdb__error" role="alert">
          <Icon name="alert" size={14} /> {error}
          <button type="button" className="sdb__x" aria-label="Dismiss" onClick={() => setError(null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="ltool__body">
          <div className="ltool__empty">
            <p>{loading}…</p>
            <p>MusicBrainz is often busy, so a new album can take up to a minute. After that it opens straight away.</p>
          </div>
        </div>
      ) : pick ? (
        <div className="ltool__body">
          {pick.list.length ? (
            <Candidates list={pick.list} onPick={choose} />
          ) : (
            <div className="ltool__empty">
              <p>No {detail ? 'other ' : ''}albums found on MusicBrainz. Try searching for the artist and album name from the Albums page.</p>
            </div>
          )}
        </div>
      ) : detail ? (
        <>
          <div className="sdb__filters">
            <div className="sdb__row">
              <strong className="alb__sum">{summary(detail.tracks, detail.instrument)}</strong>
              {missing.length === 0 ? <span className="sdb__vid">Complete</span> : null}
              <select className="sdb__select alb__ed" aria-label="Edition" value={detail.editionId} onChange={(e) => changeEdition(detail, e.target.value)}>
                {detail.editions.map((e) => (
                  <option key={e.id} value={e.id}>
                    {editionLabel(e)}
                  </option>
                ))}
              </select>
              <button type="button" className="sdb__clear" onClick={() => changeAlbum(detail)}>
                Change album
              </button>
              {toWish.length ? (
                <button type="button" className="lib__btn lib__btn--accent alb__all" onClick={() => void wish(detail, toWish)}>
                  <Icon name="plus" size={13} /> Add {toWish.length === 1 ? '1 missing song' : `${toWish.length} missing songs`} to wishlist
                </button>
              ) : null}
            </div>
            {!detail.catalogReady ? <div className="ltool__muted">The chart catalog is still downloading, so available charts aren't shown yet.</div> : null}
          </div>
          <div className="alb__tracks">
            {detail.tracks.map((t, i) => (
              <div key={`${t.disc}-${t.n}-${i}`} className={`alb__track ${t.status === 'ignored' ? 'alb__track--off' : ''}`}>
                <span className="alb__n">{discs ? `${t.disc}-${t.n}` : t.n}</span>
                <span className="alb__name">
                  <span className="alb__title" title={t.title}>{t.title}</span>
                  {t.artist ? <span className="sdb__dim"> {t.artist}</span> : null}
                </span>
                <span className="sdb__dim alb__len">{time(t.lengthSeconds)}</span>
                <span className="alb__state">
                  {t.status === 'have' ? (
                    <span className="sdb__vid" title={t.song ? t.song.abs : undefined}>{t.mark ? 'Have it (set by you)' : 'Have it'}</span>
                  ) : t.status === 'other' && t.song ? (
                    <span className="alb__other" title={t.song.abs}>
                      Have it{t.song.variant ? `, ${t.song.variant}` : ''}
                      {t.song.album ? `, from ${t.song.album}` : ', no album tag'}
                    </span>
                  ) : t.status === 'ignored' ? (
                    <span className="sdb__dim">Not counted</span>
                  ) : (
                    <span className="alb__missing" title={t.song?.abs}>{missingText(t, detail)}</span>
                  )}
                </span>
                <span className="alb__acts">
                  {isMissing(t) ? <ChartButton charts={t.charts} artist={t.artist || detail.artist} title={t.title} /> : null}
                  {t.wishId !== null ? (
                    <button type="button" className="lib__btn alb__act" title="Take it off your wishlist" onClick={() => void unwish(t.wishId as number)}>
                      <Icon name="check" size={12} /> On wishlist
                    </button>
                  ) : isMissing(t) || t.status === 'other' ? (
                    <button
                      type="button"
                      className="lib__btn alb__act"
                      title={t.status === 'other' ? 'You want this album’s version as well' : undefined}
                      onClick={() => void wish(detail, [t])}
                    >
                      <Icon name="plus" size={12} /> Wishlist
                    </button>
                  ) : null}
                  {t.mark ? (
                    <button type="button" className="sdb__clear" onClick={() => void mark(detail, t, null)}>
                      Undo
                    </button>
                  ) : isMissing(t) ? (
                    <>
                      <button type="button" className="ltool__iconbtn" title="I have this" aria-label={`I have ${t.title}`} onClick={() => void mark(detail, t, 'have')}>
                        <Icon name="check" size={13} />
                      </button>
                      <button
                        type="button"
                        className="ltool__iconbtn"
                        title="Ignore this track (intros, skits)"
                        aria-label={`Ignore ${t.title}`}
                        onClick={() => void mark(detail, t, 'ignore')}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="sdb__filters">
            <div className="sdb__search">
              <Icon name="search" size={14} />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  toTop()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim() && !visible.length) searchOnline()
                }}
                placeholder="Search your albums, or type any artist and album"
                aria-label="Search albums"
                spellCheck={false}
              />
              {search ? (
                <button type="button" className="sdb__x" aria-label="Clear search" onClick={() => setSearch('')}>
                  <Icon name="close" size={12} />
                </button>
              ) : null}
            </div>
            <div className="sdb__row">
              {chip('all', 'All')}
              {chip('missing', 'Missing songs', 'Checked, and something is missing')}
              {chip('complete', 'Complete')}
              {chip('unchecked', 'Not checked yet', 'Open an album to check it')}
              {search.trim() ? (
                <button type="button" className="lib__btn" onClick={searchOnline}>
                  <Icon name="globe" size={13} /> Look up “{search.trim()}” online
                </button>
              ) : null}
              <span className="sdb__count">{visible.length} shown</span>
            </div>
          </div>
          {albums === null ? (
            <div className="ltool__body">
              <p className="ltool__muted">Loading… The first time, this reads which instruments each of your songs has.</p>
            </div>
          ) : (
            <div className="sdb__table">
              <div className="sdb__head alb__grid">
                {th('album', 'Album')}
                {th('artist', 'Artist')}
                {th('year', 'Year')}
                {th('songs', part && part !== 'any' ? `With ${part}` : 'Songs')}
                <span className="sdb__th">Album check</span>
              </div>
              <div className="sdb__scroll" ref={scroller} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
                {!visible.length ? <p className="ltool__muted alb__none">None of your albums match.{search.trim() ? ' You can still look it up online.' : ''}</p> : null}
                <div style={{ height: visible.length * ROW_H, position: 'relative' }}>
                  {visible.slice(first, last).map((a, i) => (
                    <button key={a.key} type="button" className="sdb__tr alb__grid alb__row" style={{ top: (first + i) * ROW_H, height: ROW_H }} onClick={() => open(a)}>
                      <span className="sdb__td sdb__c-title">{a.album}</span>
                      <span className="sdb__td">{a.artist}</span>
                      <span className="sdb__td sdb__dim">{a.year ?? ''}</span>
                      <span className="sdb__td">{a.songs}</span>
                      <span className="sdb__td">
                        {!a.checked ? (
                          <span className="sdb__dim">Not checked yet</span>
                        ) : (
                          <span className={`sdb__vid ${stateOf(a) === 'missing' ? 'sdb__vid--warn' : ''}`}>
                            {stateOf(a) === 'complete' ? 'Complete, ' : ''}
                            {a.checked.have} of {a.checked.total}
                            {a.checked.other ? `, ${a.checked.other} from other albums` : ''}
                            {a.checked.noPart ? `, ${a.checked.noPart} without ${part ?? 'your part'}` : ''}
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
