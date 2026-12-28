// Download button for a song that's missing from an album or on the wishlist
// (YARG additions), plus a search for all of its charts.

import type { ChartHit, MyInstrument } from '../../../shared/types'
import { useStore } from '../store'
import { isAutoDownloadable, stripTags } from '../utils'
import { Icon } from './Icon'

export const PARTS: { id: MyInstrument; label: string }[] = [
  { id: 'drums', label: 'Drums' },
  { id: 'guitar', label: 'Guitar' },
  { id: 'bass', label: 'Bass' },
  { id: 'keys', label: 'Keys' },
  { id: 'vocals', label: 'Vocals' },
  { id: 'any', label: 'Any' }
]

/** Which part songs must have to count; shared by Albums and the Wishlist. */
export function InstrumentPicker({ value, onChange }: { value: MyInstrument | null; onChange: (i: MyInstrument) => void }): JSX.Element {
  return (
    <label className="alb__inst" title="Only songs with this part count">
      My instrument
      <select className="sdb__select" value={value ?? ''} disabled={!value} onChange={(e) => onChange(e.target.value as MyInstrument)}>
        {PARTS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Only charts with your instrument. Right version first, then downloads by itself, then no conversion, then most downloaded. */
export function bestChart(charts: ChartHit[]): ChartHit | null {
  const rank = (c: ChartHit): number => (c.variant ? 4 : 0) + (isAutoDownloadable(c.song) ? 0 : 2) + (c.song.needsConversion ? 1 : 0)
  return charts.filter((c) => c.plays).sort((a, b) => rank(a) - rank(b) || (b.song.downloads ?? 0) - (a.song.downloads ?? 0))[0] ?? null
}

export function searchFor(artist: string, title: string): void {
  const st = useStore.getState()
  st.setShowLibrary(false)
  void st.pickSearch(`${artist} ${title}`.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim())
}

export function ChartButton({ charts, artist, title }: { charts: ChartHit[]; artist: string; title: string }): JSX.Element {
  const queued = useStore((s) => s.enqueuedKeys)
  const best = bestChart(charts)
  const auto = best && isAutoDownloadable(best.song)
  return (
    <>
      {best && auto ? (
        <button
          type="button"
          className="lib__btn alb__act"
          disabled={!!queued[best.song.key]}
          title={`${stripTags(best.song.title)}${best.song.charter ? `, charted by ${stripTags(best.song.charter)}` : ''}`}
          onClick={() => void useStore.getState().openDownload(best.song)}
        >
          <Icon name={queued[best.song.key] ? 'check' : 'download'} size={12} />{' '}
          {queued[best.song.key] ? 'Downloading' : best.variant ? `Get ${best.variant} chart` : 'Get chart'}
        </button>
      ) : null}
      <button
        type="button"
        className={auto ? 'ltool__iconbtn' : 'lib__btn alb__act'}
        title={charts.length ? `See ${charts.length === 1 ? 'the chart' : `all ${charts.length} charts`} in Search` : 'Search for a chart'}
        aria-label={`Search charts of ${title}`}
        onClick={() => searchFor(artist, title)}
      >
        <Icon name="search" size={auto ? 13 : 12} />
        {auto ? null : charts.length ? ' See chart' : ' Search'}
      </button>
    </>
  )
}
