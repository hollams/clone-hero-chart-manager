// Find videos (YARG additions): for songs with no video, search YouTube, pick
// one per song, download in the background, then hand them all to auto-sync.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { YtJobUpdate, YtResult, YtStatus } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { formatLength, stripTags } from '../utils'
import type { BatchEntry } from './BatchSyncDialog'
import { Icon } from './Icon'
import './VideoSync.css'
import './FindVideos.css'

export interface FindSong {
  songAbs: string
  title: string
  artist: string
  seconds: number | null
}

interface Row {
  query: string
  results: YtResult[] | null
  searching: boolean
  error: string | null
  picked: { url: string; label: string } | null
  skipped: boolean
  jobId: string | null
  job: YtJobUpdate | null
}

// Versions that rarely line up with the chart, or are only a still picture.
const OTHER = /\b(live|cover(ed)?|karaoke|reacti?on|reacts?|tutorial|lesson|how to play|guitar hero|clone hero|rock band|yarg|rocksmith|fortnite|instrumental|nightcore|8d|sped up|slowed|remix|acoustic|teaser|trailer|1 hour)\b/gi
const STILL = /\b(lyrics?|audio|visuali[sz]er)\b/i
const plain = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Lower is better. */
export function rate(r: YtResult, song: FindSong, place: number): number {
  let bad = place
  const have = plain(`${r.title} ${r.channel}`)
  const title = stripTags(song.title)
  if (!have.includes(plain(title))) bad += 15
  if (!have.includes(plain(stripTags(song.artist)))) bad += 8
  if (r.seconds !== null && song.seconds) {
    const diff = r.seconds - song.seconds
    // A longer video usually just has an intro; a shorter one is missing something.
    bad += Math.min(30, diff < 0 ? -diff / 3 : diff / 6)
  }
  const other = (r.title.match(OTHER) ?? []).filter((w) => !plain(title).includes(plain(w)))
  if (other.length) bad += 20
  if (/official (music )?video/i.test(r.title)) bad -= 8
  else if (STILL.test(r.title) || / - topic$/i.test(r.channel)) bad += 8
  return bad
}

const views = (n: number | null): string =>
  n === null ? '' : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B views` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`

const lengthDiff = (r: YtResult, song: FindSong): string | null => {
  if (r.seconds === null || !song.seconds) return null
  const d = Math.round(r.seconds - song.seconds)
  if (Math.abs(d) < 2) return 'same length as the song'
  return `${formatLength(Math.abs(d))} ${d > 0 ? 'longer' : 'shorter'} than the song`
}

let jobSeq = 0

export function FindVideosDialog({
  songs,
  onClose,
  onDone
}: {
  songs: FindSong[]
  onClose: () => void
  /** Everything is picked and downloaded: sync these. */
  onDone: (entries: BatchEntry[]) => void
}): JSX.Element {
  const [status, setStatus] = useState<YtStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  const [note, setNote] = useState<{ text: string; err: boolean } | null>(null)
  const [rows, setRows] = useState<Row[]>(() =>
    songs.map((s) => ({
      query: `${stripTags(s.artist)} ${stripTags(s.title)} official video`,
      results: null, searching: false, error: null, picked: null, skipped: false, jobId: null, job: null
    }))
  )
  const [at, setAt] = useState(0)
  const [link, setLink] = useState('')
  const [sureClose, setSureClose] = useState(false)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const listEl = useRef<HTMLDivElement>(null)

  const patch = useCallback((i: number, p: Partial<Row>): void => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...p } : x))), [])

  const check = useCallback(async () => {
    try {
      setStatus(await window.api.ytStatus())
    } catch (e) {
      setNote({ text: userMsg(e), err: true })
    }
  }, [])
  useEffect(() => void check(), [check])

  useEffect(
    () => window.api.onYtUpdate((u) => setRows((r) => r.map((x) => (x.jobId === u.jobId ? { ...x, job: u } : x)))),
    []
  )

  const install = async (): Promise<void> => {
    setInstalling(true)
    setNote({ text: 'Getting yt-dlp from its official GitHub page (about 25 MB)…', err: false })
    try {
      const v = await window.api.ytInstall()
      setNote({ text: `yt-dlp ${v} is ready.`, err: false })
      await check()
    } catch (e) {
      setNote({ text: userMsg(e), err: true })
    } finally {
      setInstalling(false)
    }
  }

  const search = useCallback(
    async (i: number, query?: string): Promise<void> => {
      const q = query ?? rowsRef.current[i].query
      patch(i, { searching: true, error: null })
      try {
        const found = await window.api.ytSearch(q)
        const ranked = found
          .map((r, k) => ({ r, s: rate(r, songs[i], k) }))
          .sort((a, b) => a.s - b.s)
          .map((x) => x.r)
        patch(i, { results: ranked, searching: false })
      } catch (e) {
        patch(i, { results: [], searching: false, error: userMsg(e) })
      }
    },
    [patch, songs]
  )

  // Search for the song on screen, and the next one so it's ready when you get there.
  const ready = !!status?.version
  useEffect(() => {
    if (!ready) return
    const need = (r: Row | undefined): boolean => !!r && !r.results && !r.searching && !r.picked && !r.skipped
    if (need(rows[at])) void search(at)
    const next = rows.findIndex((r, k) => k > at && !r.picked && !r.skipped)
    if (next >= 0 && need(rows[next]) && rows[at]?.results) void search(next)
  }, [ready, at, rows, search])

  useEffect(() => {
    listEl.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [at])

  /** On to the next undecided song (after this one, then from the top). */
  const advance = (from: number): void => {
    const open = (k: number): boolean => k !== from && !rowsRef.current[k].picked && !rowsRef.current[k].skipped
    const order = [...songs.keys()].filter((k) => k > from).concat([...songs.keys()].filter((k) => k < from))
    const next = order.find(open)
    setLink('')
    if (next !== undefined) setAt(next)
  }

  const pick = (i: number, url: string, label: string): void => {
    const jobId = `yt${Date.now()}-${jobSeq++}`
    patch(i, { picked: { url, label }, skipped: false, jobId, job: null })
    window.api.ytGet(jobId, { songAbs: songs[i].songAbs, url, artist: stripTags(songs[i].artist), title: stripTags(songs[i].title) })
    advance(i)
  }
  const skip = (i: number): void => {
    patch(i, { skipped: true })
    advance(i)
  }
  /** Take a pick back: stops the download, or deletes the file it made. */
  const unpick = async (i: number): Promise<void> => {
    const id = rows[i].jobId
    patch(i, { picked: null, skipped: false, jobId: null, job: null })
    setAt(i)
    if (id) await window.api.ytCancel(id).catch((e) => setNote({ text: userMsg(e), err: true }))
  }

  const useLink = (): void => {
    const u = link.trim()
    if (!/^https?:\/\/\S+$/i.test(u)) return setNote({ text: 'Paste a full link, starting with https://', err: true })
    setNote(null)
    pick(at, u, u.replace(/^https?:\/\/(www\.)?/i, ''))
  }

  const c = useMemo(() => {
    const picked = rows.filter((r) => r.picked)
    return {
      picked: picked.length,
      done: picked.filter((r) => r.job?.state === 'done').length,
      failed: picked.filter((r) => r.job?.state === 'failed').length,
      open: rows.filter((r) => !r.picked && !r.skipped).length
    }
  }, [rows])
  const active = c.picked - c.done - c.failed

  const finish = (): void =>
    onDone(
      songs.flatMap((s, i) =>
        rows[i].job?.state === 'done' && rows[i].job?.path
          ? [{ songAbs: s.songAbs, videoPath: rows[i].job?.path as string, title: s.title, artist: s.artist }]
          : []
      )
    )
  // Every song decided and every download in: straight on to auto-sync.
  useEffect(() => {
    if (!c.open && !active && !c.failed && c.done) finish()
  }, [c, active])

  const close = (): void => {
    if (active && !sureClose) {
      setSureClose(true)
      setNote({ text: `${active} download${active === 1 ? ' is' : 's are'} not finished. Close again to stop ${active === 1 ? 'it' : 'them'}.`, err: true })
      return
    }
    for (const r of rows) if (r.jobId && r.job?.state !== 'done' && r.job?.state !== 'failed') void window.api.ytCancel(r.jobId)
    onClose()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const song = songs[at]
  const row = rows[at]
  const state = (r: Row): JSX.Element => {
    if (r.skipped) return <span className="sdb__dim">skipped</span>
    if (!r.picked) return r.searching ? <span className="sdb__dim">searching…</span> : <span />
    if (!r.job) return <span className="sdb__dim">in line</span>
    if (r.job.state === 'done') return <span className="bsync__ok"><Icon name="check" size={12} /> ready</span>
    if (r.job.state === 'failed') return <span className="bsync__fail">failed</span>
    return <span className="bsync__working">{Math.round(r.job.pct ?? 0)}%</span>
  }

  return (
    <div className="vs__backdrop">
      <div className="vs fv">
        <header className="vs__head">
          <div className="vs__titles">
            <span className="vs__kicker">Find videos</span>
            <h2>{songs.length} song{songs.length === 1 ? '' : 's'}</h2>
            <span className="vs__current">
              {c.open} to choose · {c.done} of {c.picked} downloaded{c.failed ? ` · ${c.failed} failed` : ''}
              {status ? ` · saves to ${status.folder ?? 'a new "YARG videos" folder in Videos'}` : ''}
            </span>
          </div>
          {status?.version ? (
            <button type="button" className="lib__btn" disabled={installing || !!active} onClick={() => void install()} title={`Now: ${status.version}. Do this if searches or downloads stop working.`}>
              <Icon name="refresh" size={14} /> {installing ? 'Updating…' : 'Update yt-dlp'}
            </button>
          ) : null}
          <button type="button" className="sdb__x vs__close" onClick={close} title="Close (Esc)">
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="fv__body">
          <div className="fv__songs" ref={listEl}>
            {songs.map((s, i) => (
              <button key={s.songAbs} type="button" data-i={i} className={`fv__song ${i === at ? 'fv__song--on' : ''}`} onClick={() => setAt(i)}>
                <span className="fv__songname">
                  <strong>{stripTags(s.title)}</strong>
                  <span className="sdb__dim">{stripTags(s.artist)}</span>
                </span>
                {state(rows[i])}
              </button>
            ))}
          </div>

          <div className="fv__main">
            {!status ? <p className="vs__dim">Checking for yt-dlp…</p> : null}
            {status && !status.version ? (
              <div className="fv__setup">
                <h3>One thing to set up first</h3>
                <p>Searching and downloading is done by yt-dlp, a free program. The app keeps its own copy; nothing else on your PC changes.</p>
                <button type="button" className="lib__btn lib__btn--accent" disabled={installing} onClick={() => void install()}>
                  {installing ? 'Getting yt-dlp…' : 'Get yt-dlp'}
                </button>
              </div>
            ) : null}
            {status?.version && !status.js ? (
              <p className="fv__warn">YouTube downloads need Node.js 22 or newer (nodejs.org), and it wasn&apos;t found. Some downloads will fail until it&apos;s installed.</p>
            ) : null}
            {status?.version && !status.ffmpeg ? (
              <p className="fv__warn">
                Downloads need ffmpeg to join picture and sound.{' '}
                <button type="button" className="lib__btn" onClick={() => void window.api.syncPickFfmpeg().then(check).catch((e) => setNote({ text: userMsg(e), err: true }))}>
                  Find ffmpeg.exe…
                </button>
              </p>
            ) : null}
            {status?.version ? (
              <>
                <div className="fv__title">
                  <h3>
                    {stripTags(song.title)} <span className="vs__artist">{stripTags(song.artist)}</span>
                  </h3>
                  <span className="sdb__dim">{song.seconds ? `Song length ${formatLength(song.seconds)}` : 'Song length unknown'}</span>
                </div>
                {row.picked ? (
                  <div className="fv__picked">
                    <span>
                      <strong>{row.picked.label}</strong>
                      <br />
                      {row.job?.state === 'failed' ? <span className="bsync__fail">{row.job.error}</span> : state(row)}
                    </span>
                    <button type="button" className="lib__btn" onClick={() => void unpick(at)} title="Stops the download or deletes the downloaded file, so you can choose again">
                      Choose a different one
                    </button>
                  </div>
                ) : (
                  <>
                    <form
                      className="fv__search"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void search(at)
                      }}
                    >
                      <input value={row.query} onChange={(e) => patch(at, { query: e.target.value })} spellCheck={false} aria-label="Search YouTube" />
                      <button type="submit" className="lib__btn" disabled={row.searching}>
                        <Icon name="search" size={14} /> Search
                      </button>
                      <button type="button" className="lib__btn" onClick={() => skip(at)}>
                        Skip this song
                      </button>
                    </form>
                    <div className="fv__results">
                      {row.searching ? <p className="vs__dim">Searching YouTube…</p> : null}
                      {row.error ? <p className="bsync__fail">{row.error}</p> : null}
                      {!row.searching && row.results && !row.results.length && !row.error ? <p className="vs__dim">Nothing found. Try other words, or paste a link below.</p> : null}
                      {!row.searching
                        ? row.results?.map((r, k) => (
                            <div key={r.id} className={`fv__res ${k === 0 ? 'fv__res--best' : ''}`}>
                              <img src={`https://i.ytimg.com/vi/${r.id}/mqdefault.jpg`} alt="" loading="lazy" />
                              <div className="fv__info">
                                <strong>{r.title}</strong>
                                <span className="sdb__dim">{[r.channel, views(r.views)].filter(Boolean).join(' · ')}</span>
                                <span className="sdb__dim">
                                  {r.seconds !== null ? formatLength(r.seconds) : 'Length unknown'}
                                  {lengthDiff(r, song) ? ` · ${lengthDiff(r, song)}` : ''}
                                  {k === 0 ? <span className="fv__best">closest match</span> : null}
                                </span>
                              </div>
                              <button type="button" className="lib__btn" onClick={() => window.api.openExternal(r.url)} title="Watch it on YouTube">
                                <Icon name="external" size={14} /> Watch
                              </button>
                              <button type="button" className="lib__btn lib__btn--accent" onClick={() => pick(at, r.url, r.title)}>
                                Use this
                              </button>
                            </div>
                          ))
                        : null}
                    </div>
                    <form
                      className="fv__search"
                      onSubmit={(e) => {
                        e.preventDefault()
                        useLink()
                      }}
                    >
                      <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or paste a video link" spellCheck={false} aria-label="Video link" />
                      <button type="submit" className="lib__btn" disabled={!link.trim()}>
                        Use link
                      </button>
                    </form>
                  </>
                )}
              </>
            ) : null}
          </div>
        </div>

        <footer className="fv__foot">
          <span className={note?.err ? 'bsync__fail' : 'sdb__dim'}>
            {note?.text ?? (!c.open && active ? 'Auto-sync opens when the downloads finish.' : 'Picked videos download while you choose the rest.')}
          </span>
          {c.done ? (
            <button type="button" className="lib__btn" disabled={!!active} onClick={finish}>
              <Icon name="lightbulb" size={14} /> Auto-sync the {c.done} downloaded
            </button>
          ) : null}
        </footer>
      </div>
    </div>
  )
}
