// Delay matching maths for auto-sync (YARG additions). No Electron imports,
// so it can run in a worker thread (autosyncworker.ts). See autosync.ts.

import type { AutoSyncResult } from '../../shared/types'

export const SR = 8000 // Hz
const HOP = 80 // samples → 10 ms per envelope frame
const WIN = 256
const FRAME_MS = (HOP / SR) * 1000

// ── DSP ────────────────────────────────────────────────────────────────────

/** In-place radix-2 FFT. re/im length must be a power of two. */
function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const xr = re[b] * cr - im[b] * ci
        const xi = re[b] * ci + im[b] * cr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
        const t = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = t
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) (re[i] /= n), (im[i] /= n)
}

// Frequency bands (FFT bin ranges at 8 kHz / 256): ~60–125 Hz kick and bass,
// up to ~4 kHz for vocals, guitars and cymbals. Matching each band on its own
// stops the drums from drowning out the melody and vocals.
const BANDS: [number, number][] = [
  [2, 4],
  [4, 8],
  [8, 16],
  [16, 32],
  [32, 64],
  [64, 128]
]

function normalise(env: Float64Array, smooth = true): Float64Array {
  const n = env.length
  // Remove the slow trend (0.5 s moving mean), keep the rises.
  const W = 50
  const out = new Float64Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    sum += env[i]
    if (i >= W) sum -= env[i - W]
    out[i] = Math.max(0, env[i] - sum / Math.min(i + 1, W))
  }
  // Light smoothing (σ ≈ 15 ms) so encoder timing jitter can't split a peak.
  let sm = out
  if (smooth) {
    const k = [0.06, 0.24, 0.4, 0.24, 0.06]
    sm = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      let acc = 0
      for (let j = -2; j <= 2; j++) {
        const t = i + j
        if (t >= 0 && t < n) acc += out[t] * k[j + 2]
      }
      sm[i] = acc
    }
  }
  let m = 0
  for (const x of sm) m += x
  m /= n || 1
  let sd = 0
  for (let i = 0; i < n; i++) {
    sm[i] -= m
    sd += sm[i] * sm[i]
  }
  sd = Math.sqrt(sd / (n || 1)) || 1
  for (let i = 0; i < n; i++) sm[i] /= sd
  return sm
}

/** Per-band spectral-flux onset envelopes, one value per 10 ms. */
export function onsetBands(x: Float32Array): Float64Array[] {
  const frames = Math.max(0, Math.floor((x.length - WIN) / HOP) + 1)
  const bands = BANDS.map(() => new Float64Array(frames))
  const bins = WIN / 2
  const win = new Float64Array(WIN)
  for (let i = 0; i < WIN; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN)
  const re = new Float64Array(WIN)
  const im = new Float64Array(WIN)
  let prev = new Float64Array(bins)
  let cur = new Float64Array(bins)
  for (let f = 0; f < frames; f++) {
    const o = f * HOP
    for (let i = 0; i < WIN; i++) {
      re[i] = x[o + i] * win[i]
      im[i] = 0
    }
    fft(re, im)
    for (let b = 1; b < bins; b++) cur[b] = Math.log1p(100 * Math.hypot(re[b], im[b]))
    for (let k = 0; k < BANDS.length; k++) {
      const [lo, hi] = BANDS[k]
      let flux = 0
      for (let b = lo; b < hi; b++) {
        const d = cur[b] - prev[b]
        if (d > 0) flux += d
      }
      bands[k][f] = flux
    }
    ;[prev, cur] = [cur, prev]
  }
  return bands.map((b) => normalise(b))
}

/**
 * Cross-correlation c[lag] = Σ a[t]·v[t+lag] / √overlap, for lags from
 * −(a.length−1) to v.length−1. Dividing by √overlap (not overlap) keeps
 * noise at the same level for every lag while a real match still grows with
 * the overlap, so short chance overlaps can't win. Returns the array and the
 * index of lag 0.
 */
function xcorr(aBands: Float64Array[], vBands: Float64Array[], minOverlap: number): { c: Float64Array; zero: number } {
  const al = aBands[0].length
  const vl = vBands[0].length
  let n = 1
  while (n < al + vl) n <<= 1
  const sr = new Float64Array(n)
  const si = new Float64Array(n)
  for (let b = 0; b < aBands.length; b++) {
    const ar = new Float64Array(n)
    const ai = new Float64Array(n)
    const vr = new Float64Array(n)
    const vi = new Float64Array(n)
    ar.set(aBands[b])
    vr.set(vBands[b])
    fft(ar, ai)
    fft(vr, vi)
    // Σ over bands of conj(A)·V
    for (let i = 0; i < n; i++) {
      sr[i] += ar[i] * vr[i] + ai[i] * vi[i]
      si[i] += ar[i] * vi[i] - ai[i] * vr[i]
    }
  }
  fft(sr, si, true)
  const zero = al - 1
  const c = new Float64Array(al + vl - 1)
  for (let k = 0; k < c.length; k++) {
    const lag = k - zero
    const idx = lag >= 0 ? lag : n + lag
    const overlap = Math.min(al, vl - lag) - Math.max(0, -lag)
    c[k] = overlap >= minOverlap ? sr[idx] / Math.sqrt(overlap) : 0
  }
  return { c, zero }
}

function peakOf(c: Float64Array, from = 0, to = c.length): number {
  let best = from
  for (let i = from; i < to; i++) if (c[i] > c[best]) best = i
  return best
}

/** Parabolic interpolation around a peak → fractional index. */
function refine(c: Float64Array, i: number): number {
  if (i <= 0 || i >= c.length - 1) return i
  const y0 = c[i - 1]
  const y1 = c[i]
  const y2 = c[i + 1]
  const d = y0 - 2 * y1 + y2
  return d === 0 ? i : i + (0.5 * (y0 - y2)) / d
}

export interface EnvelopeMatch {
  delayMs: number
  score: number
  zscore: number
  ratio: number
}

/** Best offset of song envelope `a` inside video envelope `v` (delay = video − audio). */
export function matchEnvelopes(a: Float64Array[], v: Float64Array[]): EnvelopeMatch {
  // Require at least half the shorter track to overlap.
  const minOverlap = Math.min(a[0].length, v[0].length) * 0.5
  const { c, zero } = xcorr(a, v, minOverlap)
  const k = peakOf(c)
  // Background: everything more than 1 s away from the peak.
  let s = 0
  let s2 = 0
  let n = 0
  let second = -Infinity
  for (let i = 0; i < c.length; i++) {
    if (c[i] === 0) continue
    if (Math.abs(i - k) > 100) {
      s += c[i]
      s2 += c[i] * c[i]
      n++
      if (c[i] > second) second = c[i]
    }
  }
  const mean = n ? s / n : 0
  const sd = n ? Math.sqrt(Math.max(1e-12, s2 / n - mean * mean)) : 1
  return {
    delayMs: (refine(c, k) - zero) * FRAME_MS,
    score: c[k],
    zscore: (c[k] - mean) / sd,
    ratio: second > 0 ? c[k] / second : 99
  }
}

/** Score of a·v at one lag (frames), over a's indices [from, to). */
function dotAt(a: Float64Array[], v: Float64Array[], lag: number, from: number, to: number): number {
  let sum = 0
  let n = 0
  const vl = v[0].length
  for (let t = Math.max(from, -lag); t < to && t + lag < vl; t++) {
    for (let b = 0; b < a.length; b++) sum += a[b][t] * v[b][t + lag]
    n++
  }
  return n ? sum / Math.sqrt(n) : 0
}

/**
 * Does this section of the song agree with the overall delay? Compares the
 * section's score at the overall lag with its best score within ±10 s.
 * Returns the section's own best delay (ms) and whether it agrees.
 */
function checkSection(a: Float64Array[], v: Float64Array[], from: number, to: number, lag: number): { delayMs: number; agrees: boolean } | null {
  if (to - from < 500) return null
  // A section the video doesn't reach can't confirm anything.
  const vl = v[0].length
  const covered = Math.min(to, vl - lag) - Math.max(from, -lag)
  if (covered < (to - from) * 0.8) return null
  const at = dotAt(a, v, lag, from, to)
  let best = at
  let bestLag = lag
  for (let d = -1000; d <= 1000; d++) {
    if (d === 0) continue
    const sc = dotAt(a, v, lag + d, from, to)
    if (sc > best) {
      best = sc
      bestLag = lag + d
    }
  }
  return { delayMs: bestLag * FRAME_MS, agrees: Math.abs(bestLag - lag) <= 4 }
}


/** Full analysis of decoded song and video audio (8 kHz mono). */
export function analyse(song: Float32Array, video: Float32Array): AutoSyncResult {
  const t0 = Date.now()
  const songSec = song.length / SR
  const a = onsetBands(song)
  const v = onsetBands(video)
  const m = matchEnvelopes(a, v)

  // Check three sections (around 20 %, 50 %, 80 % of the song) agree.
  const lag = Math.round(m.delayMs / FRAME_MS)
  const frames = a[0].length
  const len = Math.min(3000, Math.floor(frames / 4))
  const checks = [0.2, 0.5, 0.8].map((p) => {
    const from = Math.max(0, Math.floor(frames * p - len / 2))
    return checkSection(a, v, from, from + len, lag)
  })
  const sections = checks.map((c) => (c ? Math.round(c.delayMs) : null))
  const done = checks.filter((c): c is { delayMs: number; agrees: boolean } => !!c)
  const agreeing = done.filter((c) => c.agrees).length
  const consistent = done.length === 3 && agreeing === 3
  // How much of the song the video covers at this delay.
  const vFrames = v[0].length
  const coveredFrames = Math.max(0, Math.min(frames, vFrames - lag) - Math.max(0, -lag))
  const coverage = frames ? coveredFrames / frames : 0

  // Three separate 30 s sections landing on the same delay (±40 ms) is very
  // unlikely by chance, so that agreement carries most of the confidence.
  let confidence: AutoSyncResult['confidence'] = 'low'
  if (consistent && coverage >= 0.6 && m.zscore >= 5.5) confidence = 'high'
  else if ((consistent && m.zscore >= 5) || (agreeing >= 2 && m.zscore >= 6)) confidence = 'medium'

  return {
    delayMs: Math.round(m.delayMs),
    confidence,
    zscore: Math.round(m.zscore * 10) / 10,
    ratio: Math.round(m.ratio * 100) / 100,
    sectionsMs: sections.map((x) => (x === null ? null : Math.round(x))),
    consistent,
    coverage: Math.round(coverage * 100) / 100,
    songSeconds: Math.round(songSec),
    videoSeconds: Math.round(video.length / SR),
    ms: Date.now() - t0
  }
}
