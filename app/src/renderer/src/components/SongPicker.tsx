// Pick a charted song from the song database (YARG additions). Used to match a
// loose video to a song by hand, and to change the song in the video sync tool.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { SongDbRow } from '../../../shared/types'
import { stripTags } from '../utils'
import { Icon } from './Icon'
import './VideoSync.css'

interface Props {
  title: string
  /** Pre-filled search, e.g. the video's artist and title. */
  initialQuery?: string
  onPick: (song: SongDbRow) => void
  onClose: () => void
  /** Extra buttons under the list (e.g. "No chart for this"). */
  extra?: React.ReactNode
}

export function SongPicker({ title, initialQuery = '', onPick, onClose, extra }: Props): JSX.Element {
  const [rows, setRows] = useState<SongDbRow[] | null>(null)
  const [q, setQ] = useState(initialQuery)
  const [hi, setHi] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void window.api.songDbList().then(setRows)
    input.current?.select()
  }, [])

  // Esc closes only the picker, not the Library behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const hits = useMemo(() => {
    if (!rows) return []
    const words = q.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
    if (!words.length) return rows.slice(0, 200)
    const scored: [SongDbRow, number][] = []
    for (const r of rows) {
      const hay = `${stripTags(r.artist)} ${stripTags(r.title)} ${r.folder}`.toLowerCase()
      let n = 0
      for (const w of words) if (hay.includes(w)) n++
      // Allow a word or two of noise in long video names.
      if (n >= Math.max(1, Math.ceil(words.length * 0.6))) scored.push([r, n])
    }
    scored.sort((a, b) => b[1] - a[1])
    return scored.slice(0, 200).map((s) => s[0])
  }, [rows, q])

  useEffect(() => setHi(0), [q])

  return (
    <div className="spk__modal" onMouseDown={onClose}>
      <div className="spk" onMouseDown={(e) => e.stopPropagation()}>
        <div className="spk__head">
          <h3>{title}</h3>
          <button type="button" className="sdb__x" onClick={onClose} title="Close">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="sdb__search">
          <Icon name="search" size={14} />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search your songs"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setHi((h) => Math.min(h + 1, hits.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setHi((h) => Math.max(h - 1, 0))
              } else if (e.key === 'Enter' && hits[hi]) onPick(hits[hi])
            }}
          />
        </div>
        <div className="spk__list">
          {rows === null ? <p className="ltool__muted">Loading…</p> : null}
          {rows && !hits.length ? <p className="ltool__muted">No songs match.</p> : null}
          {hits.map((r, i) => (
            <button
              key={r.abs}
              type="button"
              className={`spk__row ${i === hi ? 'spk__row--hi' : ''}`}
              onMouseEnter={() => setHi(i)}
              onClick={() => onPick(r)}
              title={r.abs}
            >
              <span className="spk__title">{stripTags(r.title) || r.folder}</span>
              <span className="spk__artist">{stripTags(r.artist)}</span>
              {r.videoFile ? <span className="sdb__vid">{r.videoStartTime !== null ? 'video synced' : 'has video'}</span> : null}
            </button>
          ))}
        </div>
        {extra ? <div className="spk__extra">{extra}</div> : null}
      </div>
    </div>
  )
}
