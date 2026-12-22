// Batch auto-sync (YARG additions): auto-detect the delay for many songs in a
// row. High confidence is saved straight away (and can be undone); medium,
// low and failed ones go to a review queue to sync by hand.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { AutoSyncResult, BatchUndo, BatchUpdate } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { stripTags } from '../utils'
import { Icon } from './Icon'
import { VideoSyncDialog, type NextToCheck, type SyncQueueItem } from './VideoSyncDialog'
import './VideoSync.css'

export interface BatchEntry {
  songAbs: string
  videoPath: string | null
  title: string
  artist: string
}

type RowState = {
  status: 'waiting' | 'working' | 'saved' | 'review' | 'failed' | 'undone' | 'unchanged' | 'manual'
  prevStart?: number | null
  result?: AutoSyncResult
  undo?: BatchUndo
  error?: string
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

/** Where a row's video is now: saving may have moved it into the song folder. */
const videoNow = (it: BatchEntry, r: RowState): string | null => (r.status === 'saved' && r.undo?.videoTo ? r.undo.videoTo : it.videoPath)

export function BatchSyncDialog({
  items,
  onClose,
  onReview
}: {
  items: BatchEntry[]
  /** msg: shown in the song list when the batch finished by itself. */
  onClose: (msg?: string) => void
  onReview: (queue: SyncQueueItem[]) => void
}): JSX.Element {
  const [phase, setPhase] = useState<'setup' | 'running' | 'stopping' | 'done'>('setup')
  const [rows, setRows] = useState<RowState[]>(() => items.map(() => ({ status: 'waiting' })))
  const [autoSave, setAutoSave] = useState(false)
  const [checked, setChecked] = useState<Set<number>>(new Set())
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState<number | null>(null)
  const [move, setMove] = useState(true)
  const [backup, setBackup] = useState(true)
  const [minChange, setMinChange] = useState(30)
  const [needFfmpeg, setNeedFfmpeg] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState(-1)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.api.songDbGetSetting('syncMove').then((v) => setMove(v !== '0'))
    void window.api.songDbGetSetting('syncBackup').then((v) => setBackup(v !== '0'))
    void window.api.songDbGetSetting('batchAutoSave').then((v) => setAutoSave(v === '1'))
    void window.api.songDbGetSetting('syncMinChange').then((v) => v && setMinChange(Number(v) || 30))
  }, [])

  useEffect(() => {
    return window.api.onBatchUpdate((u: BatchUpdate) => {
      if (u.type === 'start') {
        setCurrent(u.index)
        setRows((r) => r.map((x, i) => (i === u.index ? { status: 'working' } : x)))
      } else if (u.type === 'result') {
        // High confidence starts ticked, ready to save.
        if (u.status === 'review' && u.result?.confidence === 'high') setChecked((c) => new Set(c).add(u.index))
        setRows((r) =>
          r.map((x, i) => (i === u.index ? { status: u.status, prevStart: u.prevStart, result: u.result, undo: u.undo, error: u.error } : x))
        )
      } else if (u.type === 'done' || u.type === 'cancelled') {
        setCurrent(-1)
        setPhase('done')
      }
    })
  }, [])

  // Keep the song being analysed in view.
  useEffect(() => {
    if (current < 0) return
    list.current?.querySelector(`[data-i="${current}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [current])

  const counts = useMemo(() => {
    const c = { saved: 0, review: 0, failed: 0, unchanged: 0, done: 0 }
    for (const r of rows) {
      if (r.status === 'unchanged') c.unchanged++
      if (r.status === 'saved') c.saved++
      if (r.status === 'review') c.review++
      if (r.status === 'failed') c.failed++
      if (r.status !== 'waiting' && r.status !== 'working') c.done++
    }
    return c
  }, [rows])

  const start = async (): Promise<void> => {
    setError(null)
    setNeedFfmpeg(false)
    setPhase('running')
    setRows(items.map(() => ({ status: 'waiting' })))
    setChecked(new Set())
    try {
      await window.api.batchStart(
        items.map((it) => ({ songAbs: it.songAbs, videoPath: it.videoPath })),
        { autoSave, move, backup, minChangeMs: minChange }
      )
    } catch (e) {
      const msg = userMsg(e)
      if (msg.includes('FFMPEG_NOT_FOUND')) setNeedFfmpeg(true)
      else setError(msg)
      setPhase('setup')
    }
  }

  const undo = async (i: number): Promise<void> => {
    const u = rows[i].undo
    if (!u) return
    try {
      await window.api.batchUndo(u)
      setRows((r) => r.map((x, k) => (k === i ? { ...x, status: 'undone' } : x)))
    } catch (e) {
      setError(userMsg(e))
    }
  }

  const saveChecked = async (): Promise<void> => {
    const entries = [...checked]
      .filter((i) => rows[i]?.result && (rows[i].status === 'review' || rows[i].status === 'undone'))
      .map((i) => ({ index: i, songAbs: items[i].songAbs, videoPath: items[i].videoPath, delayMs: rows[i].result!.delayMs }))
    if (!entries.length) return
    setSaving(true)
    setError(null)
    try {
      const res = await window.api.batchSave(entries, { move, backup })
      setRows((r) =>
        r.map((x, i) => {
          const hit = res.find((h) => h.index === i)
          if (!hit) return x
          return hit.error ? { ...x, status: 'failed', error: hit.error } : { ...x, status: 'saved', undo: hit.undo }
        })
      )
      setChecked(new Set())
      const bad = res.filter((h) => h.error).length
      if (bad) setError(`${bad} couldn't be saved; see the list.`)
      else {
        const saved = new Set(res.map((h) => h.index))
        // Nothing left to look at: back to the song list.
        if (phase === 'done' && !items.some((_, k) => !saved.has(k) && needsCheck(k))) {
          onClose(`Batch finished: ${saved.size} saved`)
        }
      }
    } catch (e) {
      setError(userMsg(e))
    } finally {
      setSaving(false)
    }
  }

  /** After checking a song by hand: did you save a new delay there? */
  const closeCheck = async (): Promise<void> => {
    const i = checking
    setChecking(null)
    if (i === null) return
    await noteCheck(i)
  }

  /** Songs that still need a look (not saved, not skipped as already right). */
  const needsCheck = (k: number): boolean =>
    !!videoNow(items[k], rows[k]) && (rows[k].status === 'review' || rows[k].status === 'undone' || rows[k].status === 'failed')

  /** Finish the song being checked, then open the next one that needs it (or go back to the list). */
  const goNextCheck = async (): Promise<void> => {
    const i = checking
    if (i === null) return
    await noteCheck(i)
    // Songs after this one first, then any earlier ones; this one is done with.
    const order = [...items.keys()].filter((k) => k > i).concat([...items.keys()].filter((k) => k < i))
    const next = order.find((k) => needsCheck(k))
    // That was the last one: back to the song list (unless it's still listening).
    if (next === undefined && phase === 'done') onClose('Saved. That was the last song in the batch')
    else setChecking(next ?? null)
  }

  const noteCheck = async (i: number): Promise<void> => {
    const song = await window.api.songDbGet(items[i].songAbs)
    const before = rows[i].prevStart ?? null
    const now = song?.videoStartTime ?? null
    if (now !== before) {
      setRows((r) => r.map((x, k) => (k === i ? { ...x, status: 'manual' } : x)))
      setChecked((c) => {
        const n = new Set(c)
        n.delete(i)
        return n
      })
    }
  }

  const toggle = (i: number): void =>
    setChecked((c) => {
      const n = new Set(c)
      if (n.has(i)) n.delete(i)
      else n.add(i)
      return n
    })

  const review = (): void => {
    const rank = (r: RowState): number =>
      r.status === 'review' && r.result?.confidence === 'medium' ? 0 : r.status === 'review' ? 1 : 2
    const picks = items
      .map((it, i) => ({ it, r: rows[i] }))
      .filter((x, i) => (x.r.status === 'review' || x.r.status === 'failed' || x.r.status === 'undone') && !checked.has(items.indexOf(x.it)))
      .sort((a, b) => rank(a.r) - rank(b.r))
    onReview(
      picks.map(({ it, r }) => ({
        songAbs: it.songAbs,
        // An undone save may have moved the video back; the original path is right again.
        videoPath: it.videoPath,
        suggestion: r.result ?? null
      }))
    )
  }

  const close = (): void => {
    if (phase === 'running') window.api.batchCancel()
    onClose()
  }

  // Esc closes this window only (not the whole Library behind it). Caught on
  // document in the capture phase like the sync window; while a song is open
  // for checking, that window handles Esc itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || checking !== null) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const nextInfo: NextToCheck | undefined =
    checking === null
      ? undefined
      : { remaining: items.filter((_, k) => k !== checking && needsCheck(k)).length, go: () => void goNextCheck() }

  const reviewCount = rows.filter((r, i) => (r.status === 'review' || r.status === 'failed' || r.status === 'undone') && !checked.has(i)).length
  const canTick = (r: RowState): boolean => !!r.result && (r.status === 'review' || r.status === 'undone')
  const tickable = rows.map((r, i) => (canTick(r) ? i : -1)).filter((i) => i >= 0)
  const checkedCount = [...checked].filter((i) => canTick(rows[i])).length
  const pct = items.length ? Math.round((counts.done / items.length) * 100) : 0

  return (
    <div className="vs__backdrop">
      <div className="vs bsync">
        <header className="vs__head">
          <div className="vs__titles">
            <span className="vs__kicker">Auto-sync</span>
            <h2>
              {items.length} song{items.length === 1 ? '' : 's'}
            </h2>
            <span className="vs__current">
              {phase === 'setup'
                ? 'Finds each delay by matching the video’s sound to the song.'
                : `${counts.done} of ${items.length} checked · ${counts.saved} saved · ${counts.review} to review${counts.unchanged ? ` · ${counts.unchanged} already right` : ''}${counts.failed ? ` · ${counts.failed} failed` : ''}`}
            </span>
          </div>
          <button type="button" className="sdb__x vs__close" onClick={close} title={phase === 'running' ? 'Stop and close' : 'Close'}>
            <Icon name="close" size={16} />
          </button>
        </header>

        {phase !== 'setup' ? (
          <div className="bsync__bar">
            <div className="bsync__fill" style={{ width: `${pct}%` }} />
          </div>
        ) : null}

        <div className="bsync__list" ref={list}>
          <div className="bsync__row bsync__head">
            <span />
            <span>Song</span>
            <span>Video</span>
            <span className="bsync__delay">Old</span>
            <span className="bsync__delay">New</span>
            <span>Confidence</span>
            <span>Result</span>
            <span />
          </div>
          {items.map((it, i) => {
            const r = rows[i]
            return (
              <div key={it.songAbs + i} data-i={i} className={`bsync__row bsync__row--${r.status} ${checked.has(i) ? 'bsync__row--checked' : ''}`}>
                <label className="chk bsync__chk" title={canTick(r) ? 'Save this delay' : ''}>
                  <input type="checkbox" disabled={!canTick(r)} checked={checked.has(i) && canTick(r)} onChange={() => toggle(i)} />
                  <span className="chk__box">
                    <Icon name="check" size={12} />
                  </span>
                </label>
                <span className="bsync__song">
                  <strong>{stripTags(it.title)}</strong> <span className="sdb__dim">{stripTags(it.artist)}</span>
                </span>
                <span className="bsync__video sdb__dim" title={videoNow(it, r) ?? ''}>
                  {videoNow(it, r) ? baseName(videoNow(it, r) as string) : 'no video'}
                </span>
                <span className="bsync__delay sdb__dim" title="Delay before this run">
                  {r.prevStart !== undefined && r.prevStart !== null ? `${r.prevStart} ms` : r.status === 'waiting' || r.status === 'working' ? '' : '–'}
                </span>
                <span className={`bsync__delay ${r.result?.confidence === 'low' ? 'sdb__dim' : ''}`} title={r.result?.confidence === 'low' ? 'Best guess only — not reliable' : ''}>
                  {r.result ? `${r.result.delayMs} ms` : ''}
                </span>
                <span>
                  {r.result ? <span className={`vs__conf vs__conf--${r.result.confidence}`}>{r.result.confidence}</span> : null}
                </span>
                <span className="bsync__status">
                  {r.status === 'waiting' ? <span className="sdb__dim">waiting</span> : null}
                  {r.status === 'working' ? <span className="bsync__working">listening…</span> : null}
                  {r.status === 'saved' ? (
                    <>
                      <span className="bsync__ok">
                        <Icon name="check" size={12} /> saved
                      </span>
                      <button type="button" className="sdb__clear" onClick={() => void undo(i)}>
                        Undo
                      </button>
                    </>
                  ) : null}
                  {r.status === 'review' ? (
                    r.result?.confidence === 'high' ? (
                      <span className="bsync__ok">ready to save</span>
                    ) : r.result?.confidence === 'medium' ? (
                      <span className="bsync__rev">check first</span>
                    ) : (
                      <span className="bsync__fail">no reliable match</span>
                    )
                  ) : null}
                  {r.status === 'manual' ? (
                    <span className="bsync__ok">
                      <Icon name="check" size={12} /> saved by you
                    </span>
                  ) : null}
                  {r.status === 'undone' ? <span className="sdb__dim">undone</span> : null}
                  {r.status === 'unchanged' ? (
                    <span className="bsync__same" title={`New ${r.result?.delayMs} ms vs your ${r.prevStart} ms`}>
                      <Icon name="check" size={12} /> already right ({(r.result?.delayMs ?? 0) - (r.prevStart ?? 0) >= 0 ? '+' : ''}
                      {(r.result?.delayMs ?? 0) - (r.prevStart ?? 0)} ms)
                    </span>
                  ) : null}
                  {r.status === 'failed' ? (
                    <span className="bsync__fail" title={r.error}>
                      {r.error ?? 'failed'}
                    </span>
                  ) : null}
                </span>
                <span className="bsync__act">
                  {videoNow(it, r) && r.status !== 'waiting' && r.status !== 'working' ? (
                    <button type="button" className="lib__btn bsync__check" onClick={() => setChecking(i)} title="Open in video sync to preview and adjust">
                      <Icon name="play" size={11} /> Check
                    </button>
                  ) : null}
                </span>
              </div>
            )
          })}
        </div>

        <footer className="vs__foot bsync__foot">
          {phase === 'setup' ? (
            <div className="vs__checks">
              <label className="vs__check">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => {
                    setAutoSave(e.target.checked)
                    void window.api.songDbSetSetting('batchAutoSave', e.target.checked ? '1' : '0')
                  }}
                />
                Save high confidence straight away (skip the checkboxes)
              </label>
              <label className="vs__check">
                <input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} />
                Move videos into song folders
              </label>
              <label className="vs__check">
                <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
                Back up song.ini first
              </label>
              <label className="vs__check" title="For songs that already have a delay">
                Keep existing delays that are within
                <input
                  type="number"
                  className="bsync__num"
                  min={0}
                  max={1000}
                  step={5}
                  value={minChange}
                  onChange={(e) => {
                    const v = Math.max(0, Math.round(Number(e.target.value) || 0))
                    setMinChange(v)
                    void window.api.songDbSetSetting('syncMinChange', String(v))
                  }}
                />
                ms of the new one
              </label>
            </div>
          ) : (
            <div className="vs__checks">
              {phase === 'done'
                ? `Finished. ${counts.saved} saved${counts.unchanged ? `, ${counts.unchanged} already right` : ''}${checkedCount ? `, ${checkedCount} ticked to save` : ''}${reviewCount ? `, ${reviewCount} to sync by hand` : ''}.`
                : phase === 'stopping'
                  ? 'Stopping after this song…'
                  : 'Working… you can keep using the app.'}
            </div>
          )}
          <div className="vs__actions">
            {phase === 'setup' ? (
              <button type="button" className="lib__btn lib__btn--accent" disabled={!items.length} onClick={() => void start()}>
                <Icon name="lightbulb" size={14} /> Start auto-sync
              </button>
            ) : null}
            {phase === 'running' ? (
              <button
                type="button"
                className="lib__btn"
                onClick={() => {
                  window.api.batchCancel()
                  setPhase('stopping')
                }}
              >
                Stop
              </button>
            ) : null}
            {phase === 'done' && tickable.length ? (
              <>
                <button
                  type="button"
                  className="sdb__clear"
                  onClick={() => setChecked(new Set(tickable.filter((i) => rows[i].result?.confidence === 'high')))}
                >
                  Tick all high
                </button>
                <button type="button" className="sdb__clear" onClick={() => setChecked(new Set())}>
                  Untick all
                </button>
                <button type="button" className="lib__btn lib__btn--accent" disabled={!checkedCount || saving} onClick={() => void saveChecked()}>
                  <Icon name="check" size={14} /> {saving ? 'Saving…' : `Save checked (${checkedCount})`}
                </button>
              </>
            ) : null}
            {phase === 'done' && reviewCount ? (
              <button type="button" className="lib__btn" onClick={review} title="Sync the unticked ones by hand, one after another">
                <Icon name="playlist" size={14} /> Review {reviewCount} by hand
              </button>
            ) : null}
            {phase === 'done' ? (
              <button type="button" className="lib__btn" onClick={() => onClose()}>
                Close
              </button>
            ) : null}
          </div>
          {error ? <div className="vs__status vs__status--err">{error}</div> : null}
          {needFfmpeg ? (
            <div className="vs__auto">
              <button
                type="button"
                className="lib__btn lib__btn--accent"
                onClick={async () => {
                  try {
                    if (await window.api.syncPickFfmpeg()) {
                      setNeedFfmpeg(false)
                      void start()
                    }
                  } catch (e) {
                    setError(userMsg(e))
                  }
                }}
              >
                Find ffmpeg.exe…
              </button>
              <span className="vs__dim">Auto-sync needs ffmpeg. Point the app to ffmpeg.exe once (free from ffmpeg.org, or: winget install ffmpeg).</span>
            </div>
          ) : null}
        </footer>
      </div>
      {checking !== null ? (
        <VideoSyncDialog
          key={checking}
          songAbs={items[checking].songAbs}
          videoPath={videoNow(items[checking], rows[checking])}
          suggestion={rows[checking].result ?? null}
          onClose={() => void closeCheck()}
          nextCheck={nextInfo}
        />
      ) : null}
    </div>
  )
}
