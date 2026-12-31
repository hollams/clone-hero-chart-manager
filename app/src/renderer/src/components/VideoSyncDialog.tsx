// In-app video sync (YARG additions) — replaces the separate YargVideoDelay
// tool. Same workflow and hotkeys:
//   Ctrl+F1 mark the video, Ctrl+F2 mark the song audio, Ctrl+F3 save
//   (video_start_time = video − audio, and move the video into the song),
//   Ctrl+F4 move the video only, Ctrl+F5 clear.
// Extra: fine-tune the delay in 10/50 ms steps and preview both together.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { AutoSyncResult, SongDbRow, SyncAudioFile, VideoLibRow } from '../../../shared/types'
import { userMsg } from '../../../shared/errors'
import { stripTags } from '../utils'
import { Icon } from './Icon'
import { SongPicker } from './SongPicker'
import './VideoSync.css'

const videoUrl = (p: string): string => `chm-video://file/${encodeURIComponent(p)}`
/** Audio choice meaning "all tracks mixed together". */
const MIX = '__mix__'
const audioUrl = (p: string): string => `chm-audio://file/${encodeURIComponent(p)}`

export function fmtMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '--:--.---'
  const sign = ms < 0 ? '-' : ''
  const a = Math.abs(Math.round(ms))
  const m = Math.floor(a / 60000)
  const s = Math.floor((a % 60000) / 1000)
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(a % 1000).padStart(3, '0')}`
}

const sep = (p: string): string => (p.includes('\\') ? '\\' : '/')
const joinPath = (dir: string, name: string): string => `${dir.replace(/[\\/]+$/, '')}${sep(dir)}${name}`
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p
const dirName = (p: string): string => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')))

// ── Speaker split ──────────────────────────────────────────────────────────

/** Which speaker a player uses: both (normal), or only one. */
type Speaker = 'both' | 'left' | 'right'

let splitCtx: AudioContext | null = null
/** An element can only be tapped once, so remember its source node. */
const tapped = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>()

/**
 * Send a player to one speaker (mixed to mono first, so nothing is lost) or
 * back to both. Nothing is rerouted until the split is first used; from then on
 * every player goes the same way, so both have the same output latency.
 */
function routeSpeaker(el: HTMLMediaElement, speaker: Speaker): void {
  if (speaker === 'both' && !splitCtx) return
  splitCtx ??= new AudioContext()
  const ctx = splitCtx
  let src = tapped.get(el)
  if (!src) {
    src = ctx.createMediaElementSource(el)
    tapped.set(el, src)
  }
  src.disconnect()
  if (speaker === 'both') {
    src.connect(ctx.destination)
  } else {
    const mono = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' })
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 })
    src.connect(mono)
    mono.connect(merge, 0, speaker === 'left' ? 0 : 1)
    merge.connect(ctx.destination)
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
}

// ── One player ─────────────────────────────────────────────────────────────

export interface PaneHandle {
  el: () => HTMLMediaElement | null
  timeMs: () => number
  playing: () => boolean
}

interface PaneProps {
  kind: 'video' | 'audio'
  src: string | null
  label: string
  /** Shown instead of the player when there's no source. */
  empty?: React.ReactNode
  /** Controls above the player (file pickers). */
  top?: React.ReactNode
  mark: number | null
  onMark: () => void
  markLabel: string
  speaker: Speaker
  /** The user moved the position (slider or step buttons). */
  onUserSeek?: () => void
}

const MediaPane = forwardRef<PaneHandle, PaneProps>(function MediaPane(
  { kind, src, label, empty, top, mark, onMark, markLabel, speaker, onUserSeek },
  ref
) {
  const media = useRef<HTMLMediaElement | null>(null)
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const [vol, setVol] = useState(0.8)
  const [err, setErr] = useState<string | null>(null)

  useImperativeHandle(ref, () => ({
    el: () => media.current,
    timeMs: () => (media.current?.currentTime ?? 0) * 1000,
    playing: () => !!media.current && !media.current.paused
  }))

  // Smooth ms readout while playing.
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = (): void => {
      if (media.current) setT(media.current.currentTime * 1000)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  useEffect(() => {
    setErr(null)
    setT(0)
    setDur(0)
    setPlaying(false)
  }, [src])

  useEffect(() => {
    if (media.current) media.current.playbackRate = rate
  }, [rate, src])
  useEffect(() => {
    if (media.current) media.current.volume = vol
  }, [vol, src])
  useEffect(() => {
    if (media.current) routeSpeaker(media.current, speaker)
  }, [speaker, src])

  const seek = (ms: number): void => {
    const m = media.current
    if (!m) return
    const d = Number.isFinite(m.duration) ? m.duration * 1000 : Infinity
    m.currentTime = Math.max(0, Math.min(ms, d)) / 1000
    setT(m.currentTime * 1000)
    onUserSeek?.()
  }
  const nudge = (d: number): void => seek((media.current?.currentTime ?? 0) * 1000 + d)
  const toggle = (): void => {
    const m = media.current
    if (!m) return
    if (m.paused) void m.play().catch((e) => setErr(String(e?.message ?? e)))
    else m.pause()
  }

  const common = {
    src: src ?? undefined,
    preload: 'auto' as const,
    crossOrigin: 'anonymous' as const,
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      setDur(e.currentTarget.duration * 1000)
      e.currentTarget.playbackRate = rate
      e.currentTarget.volume = vol
    },
    onPlay: () => {
      setPlaying(true)
      if (splitCtx?.state === 'suspended') void splitCtx.resume().catch(() => {})
    },
    onPause: () => {
      setPlaying(false)
      if (media.current) setT(media.current.currentTime * 1000)
    },
    onSeeked: (e: React.SyntheticEvent<HTMLMediaElement>) => setT(e.currentTarget.currentTime * 1000),
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      if (!playing) setT(e.currentTarget.currentTime * 1000)
    },
    onError: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const code = e.currentTarget.error?.code
      setErr(
        code === 4
          ? "This file can't be played here (format or codec not supported)."
          : `Couldn't load the file${code ? ` (error ${code})` : ''}.`
      )
    }
  }

  return (
    <section className={`vs__pane vs__pane--${kind}`}>
      <div className="vs__panehead">
        <span className="vs__panelabel">{label}</span>
        {top}
      </div>
      <div className="vs__stage">
        {src ? (
          kind === 'video' ? (
            <video ref={(el) => (media.current = el)} {...common} onClick={toggle} />
          ) : (
            <div className="vs__audioart" onClick={toggle}>
              <Icon name="note" size={44} />
              <audio ref={(el) => (media.current = el)} {...common} />
            </div>
          )
        ) : (
          <div className="vs__empty">{empty}</div>
        )}
        {err ? <div className="vs__err">{err}</div> : null}
      </div>
      <input
        className="vs__seek"
        type="range"
        min={0}
        max={Math.max(1, Math.round(dur))}
        value={Math.min(Math.round(t), Math.round(dur) || 0)}
        disabled={!src || !dur}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <div className="vs__ctrls">
        <span className="vs__time">
          {fmtMs(t)} <span className="vs__dim">/ {fmtMs(dur || null)}</span>
        </span>
        <div className="vs__btns">
          <button type="button" disabled={!src} onClick={() => nudge(-5000)} title="Back 5 s">−5s</button>
          <button type="button" disabled={!src} onClick={() => nudge(-1000)} title="Back 1 s">−1s</button>
          <button type="button" disabled={!src} onClick={() => nudge(-100)} title="Back 100 ms">−100</button>
          <button type="button" disabled={!src} onClick={() => nudge(-10)} title="Back 10 ms">−10</button>
          <button type="button" className="vs__play" disabled={!src} onClick={toggle} title="Play / pause">
            <Icon name={playing ? 'pause' : 'play'} size={16} />
          </button>
          <button type="button" disabled={!src} onClick={() => nudge(10)} title="Forward 10 ms">+10</button>
          <button type="button" disabled={!src} onClick={() => nudge(100)} title="Forward 100 ms">+100</button>
          <button type="button" disabled={!src} onClick={() => nudge(1000)} title="Forward 1 s">+1s</button>
          <button type="button" disabled={!src} onClick={() => nudge(5000)} title="Forward 5 s">+5s</button>
        </div>
        <div className="vs__opts">
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))} title="Playback speed">
            <option value={0.25}>0.25×</option>
            <option value={0.5}>0.5×</option>
            <option value={0.75}>0.75×</option>
            <option value={1}>1×</option>
          </select>
          <input
            className="vs__vol"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={vol}
            onChange={(e) => setVol(Number(e.target.value))}
            title="Volume"
          />
        </div>
      </div>
      <button type="button" className="vs__mark" disabled={!src} onClick={onMark}>
        {markLabel}
        <span className="vs__markval">{mark !== null ? fmtMs(mark) : 'not set'}</span>
      </button>
    </section>
  )
})

// ── The dialog ─────────────────────────────────────────────────────────────

interface QueueCtl {
  pos: number
  total: number
  autoNext: boolean
  setAutoNext: (v: boolean) => void
  onPrev: () => void
  /** Go to the next song; msg is shown there (e.g. what was just saved). */
  onNext: (msg?: string) => void
  /** The last song was saved. */
  onDone: (msg: string) => void
}

/** Used when this window was opened from the batch results. */
export interface NextToCheck {
  /** How many other songs still need a look. */
  remaining: number
  /** Finish this song, then open the next one, or close up if it was the last. */
  go: () => void
}

interface Props {
  songAbs: string
  /** A loose video to start with (from the video library). */
  videoPath?: string | null
  onClose: () => void
  queue?: QueueCtl
  /** Message to show on open (e.g. "Saved the previous song"). */
  initialStatus?: string | null
  /** An auto-detect result from a batch run, to start from. */
  suggestion?: AutoSyncResult | null
  nextCheck?: NextToCheck
}

export function VideoSyncDialog({ songAbs: initialSong, videoPath: initialVideo, onClose, queue, initialStatus, suggestion, nextCheck }: Props): JSX.Element {
  const [songAbs, setSongAbs] = useState(initialSong)
  const [song, setSong] = useState<SongDbRow | null>(null)
  const [audioFiles, setAudioFiles] = useState<SyncAudioFile[]>([])
  const [audioSel, setAudioSel] = useState<string | null>(null)
  const [mix, setMix] = useState<{ songAbs: string; path: string | null; busy: boolean; error: string | null } | null>(null)
  const [videoPath, setVideoPath] = useState<string | null>(initialVideo ?? null)
  const [candidates, setCandidates] = useState<VideoLibRow[]>([])
  const [videoMark, setVideoMark] = useState<number | null>(null)
  const [audioMark, setAudioMark] = useState<number | null>(null)
  const [delay, setDelay] = useState<number | null>(null)
  const [backup, setBackup] = useState(true)
  const [moveIt, setMoveIt] = useState(true)
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'err' | 'info' } | null>(
    initialStatus ? { text: initialStatus, kind: 'ok' } : null
  )
  const [busy, setBusy] = useState(false)
  const [picker, setPicker] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [split, setSplit] = useState(false)
  const [auto, setAuto] = useState<{ running: boolean; result: AutoSyncResult | null; needFfmpeg: boolean }>({
    running: false,
    result: null,
    needFfmpeg: false
  })
  const [autoOnOpen, setAutoOnOpen] = useState(false)
  const autoRan = useRef<string | null>(null)
  /** song|video the dialog is on now, so a slow auto-detect can tell it's out of date. */
  const here = useRef('')
  here.current = `${songAbs}|${videoPath ?? ''}`
  const vRef = useRef<PaneHandle>(null)
  const aRef = useRef<PaneHandle>(null)

  const say = (text: string, kind: 'ok' | 'err' | 'info' = 'info'): void => setStatus({ text, kind })

  // Song, its audio files and any loose videos that match it.
  useEffect(() => {
    let live = true
    void (async () => {
      const [s, files, cands] = await Promise.all([
        window.api.songDbGet(songAbs),
        window.api.syncAudioFiles(songAbs),
        window.api.videoLibForSong(songAbs)
      ])
      if (!live) return
      setSong(s)
      // Start from a batch suggestion, else the song's current delay, so
      // Preview works straight away.
      if (suggestion && songAbs === initialSong) {
        setAuto({ running: false, result: suggestion, needFfmpeg: false })
        if (suggestion.confidence !== 'low') {
          setDelay(suggestion.delayMs)
          setStatus((st) => st ?? { text: `Auto-detect suggested ${suggestion.delayMs} ms (${suggestion.confidence} confidence). Preview to check, then save.`, kind: 'info' })
        } else {
          setDelay(s?.videoStartTime ?? null)
          setStatus((st) => st ?? { text: 'Auto-detect found no reliable match for this one. Sync it by hand.', kind: 'info' })
        }
      } else if (s?.videoStartTime !== null && s?.videoStartTime !== undefined) {
        const cur = s.videoStartTime
        setDelay(cur)
        setStatus((st) => st ?? { text: `Loaded the current delay (${cur} ms). Preview to check it, or mark new times.`, kind: 'info' })
      } else {
        setDelay(null)
      }
      setAudioFiles(files)
      // Several tracks (e.g. Rock Band charts): song.ogg is only the backing,
      // so play all of them mixed together.
      setAudioSel(files.length > 1 ? MIX : files[0]?.abs ?? null)
      setCandidates(cands)
      setVideoPath((v) => v ?? (s?.videoFile ? joinPath(s.abs, s.videoFile) : cands[0]?.path ?? null))
    })()
    return () => {
      live = false
    }
  }, [songAbs])

  useEffect(() => {
    void window.api.songDbGetSetting('syncBackup').then((v) => setBackup(v !== '0'))
    void window.api.songDbGetSetting('syncMove').then((v) => setMoveIt(v !== '0'))
    void window.api.songDbGetSetting('syncSplit').then((v) => setSplit(v === '1'))
    void window.api.songDbGetSetting('syncAutoDetect').then((v) => setAutoOnOpen(v === '1'))
  }, [])

  useEffect(() => {
    // Keep a batch suggestion while it's still the song it was made for.
    setAuto((a) =>
      a.result && a.result === suggestion && songAbs === initialSong ? a : { running: false, result: null, needFfmpeg: false }
    )
  }, [songAbs, videoPath])

  // Build the full mix when it's chosen (cached on disk after the first time).
  useEffect(() => {
    if (audioSel !== MIX) return
    if (mix && mix.songAbs === songAbs && (mix.path || mix.busy)) return
    let live = true
    setMix({ songAbs, path: null, busy: true, error: null })
    window.api
      .syncMixAudio(songAbs)
      .then((p) => live && setMix({ songAbs, path: p, busy: false, error: null }))
      .catch((e) => {
        if (!live) return
        const msg = userMsg(e)
        setMix({ songAbs, path: null, busy: false, error: msg })
        if (msg.includes('FFMPEG_NOT_FOUND')) setAuto((a) => ({ ...a, needFfmpeg: true }))
        // Fall back to the first single track.
        setAudioSel((sel) => (sel === MIX ? audioFiles[0]?.abs ?? null : sel))
        say(msg.includes('FFMPEG_NOT_FOUND') ? 'Playing all tracks together needs ffmpeg; playing one track instead.' : `Couldn't mix the tracks: ${msg}`, 'err')
      })
    return () => {
      live = false
    }
  }, [audioSel, songAbs])

  const audioSrc =
    audioSel === MIX ? (mix && mix.songAbs === songAbs && mix.path ? videoUrl(mix.path) : null) : audioSel ? audioUrl(audioSel) : null

  // Delay follows the marks; it can then be fine-tuned.
  useEffect(() => {
    if (videoMark !== null && audioMark !== null) setDelay(Math.round(videoMark - audioMark))
  }, [videoMark, audioMark])

  const videoInSong = !!videoPath && dirName(videoPath).toLowerCase() === songAbs.toLowerCase()

  const markVideo = useCallback(() => {
    const h = vRef.current
    if (!h?.el()) return say('Load a video on the left first.', 'err')
    setVideoMark(Math.round(h.timeMs()))
    say(`Video marked at ${fmtMs(h.timeMs())}${h.playing() ? ' (still playing – pause for an exact mark)' : ''}`)
  }, [])
  const markAudio = useCallback(() => {
    const h = aRef.current
    if (!h?.el()) return say('Load the song audio on the right first.', 'err')
    setAudioMark(Math.round(h.timeMs()))
    say(`Audio marked at ${fmtMs(h.timeMs())}${h.playing() ? ' (still playing – pause for an exact mark)' : ''}`)
  }, [])

  const stopAll = (): void => {
    vRef.current?.el()?.pause()
    aRef.current?.el()?.pause()
    setPreviewing(false)
  }

  // While previewing, keep the video locked to the song at the current delay,
  // so a changed delay is heard straight away. Small differences are closed by
  // running the video slightly fast or slow (a jump takes time to land, which
  // would throw the timing off); big ones by a jump.
  const delayRef = useRef<number | null>(null)
  delayRef.current = delay
  useEffect(() => {
    if (!previewing) return
    let farSince = 0
    let jumpedAt = 0
    let lead = 0.05 // how long a jump takes to land, learned as we go
    let correcting = true // start by settling in, and again after every change
    let lastDelay = delayRef.current
    const id = window.setInterval(() => {
      const v = vRef.current?.el()
      const a = aRef.current?.el()
      const d = delayRef.current
      if (!v || !a || d === null || v.paused || a.paused || v.seeking || a.seeking || v.readyState < 3 || a.readyState < 3) return
      if (d !== lastDelay) {
        lastDelay = d
        correcting = true
      }
      const target = a.currentTime + d / 1000
      if (target < 0) return // the video starts later than this
      const off = v.currentTime - target
      const now = performance.now()
      if (Math.abs(off) > 0.2) {
        // Wait a moment, so typing a number doesn't jump on every digit.
        if (!farSince) farSince = now
        if (now - farSince < 250 || now - jumpedAt < 400) return
        v.playbackRate = a.playbackRate
        correcting = true
        v.currentTime = target + lead * a.playbackRate
        jumpedAt = now
        farSince = 0
        return
      }
      farSince = 0
      if (jumpedAt) {
        lead = Math.min(0.5, Math.max(0, lead - off))
        jumpedAt = 0
      }
      if (Math.abs(off) > (correcting ? 0.0015 : 0.005)) {
        const push = Math.min(0.25, Math.max(0.02, Math.abs(off) * 4))
        v.playbackRate = a.playbackRate * (off > 0 ? 1 - push : 1 + push)
        correcting = true
      } else if (correcting || v.playbackRate !== a.playbackRate) {
        v.playbackRate = a.playbackRate
        correcting = false
      }
    }, 30)
    return () => {
      window.clearInterval(id)
      const v = vRef.current?.el()
      const a = aRef.current?.el()
      if (v && a) v.playbackRate = a.playbackRate
    }
  }, [previewing])

  /** Moving the video during a preview takes the song along (the reverse happens by itself). */
  const followVideo = (): void => {
    const v = vRef.current?.el()
    const a = aRef.current?.el()
    if (!previewing || !v || !a || delay === null) return
    a.currentTime = Math.max(0, v.currentTime - delay / 1000)
  }

  /** Play both together with the current delay: video time = audio time + delay. */
  const preview = (): void => {
    const v = vRef.current?.el()
    const a = aRef.current?.el()
    if (!v || !a || delay === null) return
    const from = Math.max(0, -delay, (audioMark ?? 0) - 3000)
    a.currentTime = from / 1000
    v.currentTime = (from + delay) / 1000
    v.playbackRate = 1
    a.playbackRate = 1
    void Promise.all([v.play(), a.play()]).catch(() => {})
    setPreviewing(true)
    say(`Previewing from ${fmtMs(from)} at ${delay} ms. Change the delay while it plays until it lines up.`)
  }

  const toggleSplit = (): void => {
    const on = !split
    setSplit(on)
    void window.api.songDbSetSetting('syncSplit', on ? '1' : '0')
  }

  const previewButton = (text: string): JSX.Element =>
    previewing ? (
      <button type="button" className="lib__btn" onClick={stopAll}>
        <Icon name="pause" size={14} /> Stop
      </button>
    ) : (
      <button
        type="button"
        className="lib__btn"
        disabled={delay === null || !videoPath || !audioSel}
        onClick={preview}
        title="Play video and audio together with this delay"
      >
        <Icon name="play" size={14} /> {text}
      </button>
    )

  const release = async (): Promise<void> => {
    const v = vRef.current?.el()
    if (v) {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
    if (videoPath) await window.api.syncReleaseVideo(videoPath)
  }

  const moveVideo = async (): Promise<string | null> => {
    if (!videoPath) {
      say('No video loaded.', 'err')
      return null
    }
    if (videoInSong) return videoPath
    const from = videoPath
    await release()
    setVideoPath(null)
    try {
      const target = await window.api.syncMoveVideo(from, songAbs)
      setVideoPath(target)
      return target
    } catch (e) {
      setVideoPath(from)
      throw e
    }
  }

  const save = async (): Promise<void> => {
    if (delay === null) {
      say('Mark the video (Ctrl+F1) and the audio (Ctrl+F2), or use Auto-detect, first.', 'err')
      return
    }
    setBusy(true)
    stopAll()
    try {
      const am = audioMark ?? 0
      const res = await window.api.syncApply(songAbs, am + delay, am, backup, auto.result?.delayMs === delay)
      let msg = `Saved video_start_time = ${res.delay} ms`
      if (moveIt && videoPath && !videoInSong) {
        try {
          const target = await moveVideo()
          if (target) msg += ` · video moved in as ${baseName(target)}`
        } catch (e) {
          // The delay is already in song.ini; say so rather than just "failed".
          say(`Saved video_start_time = ${res.delay} ms, but the video couldn't be moved: ${userMsg(e)}`, 'err')
          setSong(await window.api.songDbGet(songAbs))
          return
        }
      }
      if (queue && queue.autoNext) {
        const go = queue.pos < queue.total ? queue.onNext : queue.onDone
        go(`${song ? stripTags(song.title) : 'Previous song'}: ${msg.charAt(0).toLowerCase()}${msg.slice(1)}`)
        return
      }
      if (nextCheck) {
        nextCheck.go()
        return
      }
      say(queue && queue.pos >= queue.total ? `${msg}. That was the last song in the queue.` : msg, 'ok')
      setSong(await window.api.songDbGet(songAbs))
    } catch (e) {
      say(userMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const moveOnly = async (): Promise<void> => {
    setBusy(true)
    try {
      const t = await moveVideo()
      if (t) say(`Video moved in as ${baseName(t)}`, 'ok')
    } catch (e) {
      say(userMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const runAuto = useCallback(async (): Promise<void> => {
    if (!videoPath) return say('Choose a video first.', 'err')
    stopAll()
    const asked = `${songAbs}|${videoPath}`
    setAuto({ running: true, result: null, needFfmpeg: false })
    say('Listening to the video and the song to find the delay…')
    try {
      const r = await window.api.syncAutoDetect(songAbs, videoPath)
      // The song or video was changed while it was listening: drop the answer.
      if (here.current !== asked) return
      setAuto({ running: false, result: r, needFfmpeg: false })
      if (r.confidence === 'low') {
        say(
          "Couldn't find a reliable match. The video may be a live or different version, or have cuts. Sync it by hand, or try the best guess.",
          'err'
        )
      } else {
        setVideoMark(null)
        setAudioMark(null)
        // Set after the marks effect so it isn't overwritten.
        setTimeout(() => setDelay(r.delayMs), 0)
        say(
          r.confidence === 'high'
            ? `Found it: ${r.delayMs} ms. Three parts of the song agree. Preview to check, then save.`
            : `Probably ${r.delayMs} ms. Check with Preview sync before saving.`,
          'ok'
        )
      }
    } catch (e) {
      if (here.current !== asked) return
      const msg = userMsg(e)
      if (msg.includes('FFMPEG_NOT_FOUND')) {
        setAuto({ running: false, result: null, needFfmpeg: true })
        say('Auto-detect needs ffmpeg, and it was not found on this PC. Point the app to ffmpeg.exe below.', 'err')
      } else {
        setAuto({ running: false, result: null, needFfmpeg: false })
        say(msg, 'err')
      }
    }
  }, [songAbs, videoPath])

  // Optionally run it as soon as a song and its video are loaded.
  useEffect(() => {
    if (!autoOnOpen || !videoPath || !audioFiles.length || (suggestion && songAbs === initialSong)) return
    const key = `${songAbs}|${videoPath}`
    if (autoRan.current === key) return
    autoRan.current = key
    void runAuto()
  }, [autoOnOpen, videoPath, audioFiles, songAbs, runAuto])

  const clear = (): void => {
    setVideoMark(null)
    setAudioMark(null)
    setDelay(null)
    say('Cleared.')
  }

  // Hotkeys, same as the old tool. Esc closes. Caught on document in the
  // capture phase so the Library's and the app's own Esc handling (which would
  // close the whole Library) never sees them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (picker) return
      if (e.ctrlKey && !e.shiftKey && !e.altKey) {
        const map: Record<string, () => void> = {
          F1: markVideo,
          F2: markAudio,
          F3: () => void save(),
          F4: () => void moveOnly(),
          F5: clear
        }
        const fn = map[e.key]
        if (fn) {
          e.preventDefault()
          e.stopPropagation()
          fn()
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const pickVideo = async (): Promise<void> => {
    const p = await window.api.syncPickVideo()
    if (p) setVideoPath(p)
  }

  const videoChoices = useMemo(() => {
    const list: { path: string; label: string }[] = []
    if (song?.videoFile) list.push({ path: joinPath(song.abs, song.videoFile), label: `${song.videoFile} (in song folder)` })
    for (const c of candidates) if (!list.some((l) => l.path === c.path)) list.push({ path: c.path, label: c.file })
    if (videoPath && !list.some((l) => l.path === videoPath)) list.push({ path: videoPath, label: baseName(videoPath) })
    return list
  }, [song, candidates, videoPath])

  const changeSong = (s: SongDbRow): void => {
    setPicker(false)
    stopAll()
    setSongAbs(s.abs)
    setAudioMark(null)
    setDelay(null)
    say(`Switched to ${stripTags(s.title)}.`)
  }

  return (
    <div className="vs__backdrop">
      <div className="vs">
        <header className="vs__head">
          {queue ? (
            <div className="vs__queue">
              <button type="button" className="lib__btn" disabled={queue.pos <= 1} onClick={queue.onPrev} title="Previous song in the queue">
                ‹
              </button>
              <span className="vs__qpos">
                {queue.pos} <span className="vs__dim">of</span> {queue.total}
              </span>
              <button
                type="button"
                className="lib__btn"
                disabled={queue.pos >= queue.total}
                onClick={() => queue.onNext()}
                title="Skip to the next song without saving"
              >
                Skip ›
              </button>
            </div>
          ) : null}
          <div className="vs__titles">
            <span className="vs__kicker">Video sync</span>
            <h2>
              {song ? stripTags(song.title) : '…'}
              <span className="vs__artist">{song ? stripTags(song.artist) : ''}</span>
            </h2>
            <span className="vs__current">
              {song?.videoStartTime !== null && song?.videoStartTime !== undefined
                ? `Current video_start_time: ${song.videoStartTime} ms`
                : 'No video_start_time yet'}
            </span>
          </div>
          <button type="button" className="lib__btn" onClick={() => setPicker(true)}>
            Change song…
          </button>
          <button type="button" className="lib__btn" onClick={() => window.api.songDbReveal(songAbs)}>
            <Icon name="external" size={14} /> Open folder
          </button>
          <button type="button" className="sdb__x vs__close" onClick={onClose} title="Close (Esc)">
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="vs__panes">
          <MediaPane
            ref={vRef}
            kind="video"
            label="Video"
            src={videoPath ? videoUrl(videoPath) : null}
            mark={videoMark}
            onMark={markVideo}
            markLabel="Mark video  Ctrl+F1"
            speaker={split ? 'left' : 'both'}
            onUserSeek={followVideo}
            top={
              <>
                <select
                  className="vs__file"
                  value={videoPath ?? ''}
                  onChange={(e) => setVideoPath(e.target.value || null)}
                  title={videoPath ?? ''}
                >
                  {!videoPath ? <option value="">No video chosen</option> : null}
                  {videoChoices.map((c) => (
                    <option key={c.path} value={c.path}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="lib__btn" onClick={() => void pickVideo()}>
                  Browse…
                </button>
              </>
            }
            empty={
              <div className="vs__emptybox">
                <Icon name="play" size={28} />
                <p>No video for this song yet.</p>
                <p className="vs__dim">
                  {candidates.length ? 'Pick one of the matches above, or browse for a file.' : 'Browse for a video file, or match one in the Video library.'}
                </p>
                <button type="button" className="lib__btn lib__btn--accent" onClick={() => void pickVideo()}>
                  Browse for a video…
                </button>
              </div>
            }
          />
          <MediaPane
            ref={aRef}
            kind="audio"
            label="Song audio"
            src={audioSrc}
            mark={audioMark}
            onMark={markAudio}
            markLabel="Mark audio  Ctrl+F2"
            speaker={split ? 'right' : 'both'}
            top={
              <select className="vs__file" value={audioSel ?? ''} onChange={(e) => setAudioSel(e.target.value || null)}>
                {!audioFiles.length ? <option value="">No audio found</option> : null}
                {audioFiles.length > 1 ? <option value={MIX}>All tracks (full mix, {audioFiles.length} files)</option> : null}
                {audioFiles.map((f) => (
                  <option key={f.abs} value={f.abs}>
                    {f.name}
                  </option>
                ))}
              </select>
            }
            empty={
              <p className="vs__dim">
                {audioSel === MIX && mix?.busy ? `Mixing ${audioFiles.length} tracks… (only slow the first time)` : 'No audio files in this song folder.'}
              </p>
            }
          />
        </div>

        <footer className="vs__foot">
          <div className="vs__delay">
            <span className="ltool__label">Delay</span>
            <div className="vs__delayrow">
              <button type="button" disabled={delay === null} onClick={() => setDelay((d) => (d ?? 0) - 50)} title="Video is ahead of the song: show it 50 ms later">−50</button>
              <button type="button" disabled={delay === null} onClick={() => setDelay((d) => (d ?? 0) - 10)} title="Video is ahead of the song: show it 10 ms later">−10</button>
              <input
                className="vs__delayval"
                type="number"
                value={delay ?? ''}
                placeholder="—"
                onChange={(e) => setDelay(e.target.value === '' ? null : Math.round(Number(e.target.value)))}
              />
              <span className="vs__dim">ms</span>
              <button type="button" disabled={delay === null} onClick={() => setDelay((d) => (d ?? 0) + 10)} title="Video is behind the song: show it 10 ms sooner">+10</button>
              <button type="button" disabled={delay === null} onClick={() => setDelay((d) => (d ?? 0) + 50)} title="Video is behind the song: show it 50 ms sooner">+50</button>
            </div>
            {previewButton('Preview')}
            <button
              type="button"
              className={`lib__btn vs__split ${split ? 'vs__split--on' : ''}`}
              aria-pressed={split}
              onClick={toggleSplit}
              title="Video sound in the left speaker, song in the right"
            >
              Split L/R
            </button>
          </div>
          <div className="vs__actions">
            <button
              type="button"
              className="lib__btn"
              disabled={auto.running || !videoPath || !audioFiles.length}
              onClick={() => void runAuto()}
              title="Compare the video's sound with the song to find the delay"
            >
              <Icon name="lightbulb" size={14} /> {auto.running ? 'Listening…' : 'Auto-detect'}
            </button>
            {previewButton('Preview sync')}
            <button type="button" className="lib__btn lib__btn--accent" disabled={busy || delay === null} onClick={() => void save()}>
              <Icon name="check" size={14} /> Save  Ctrl+F3
            </button>
            <button
              type="button"
              className="lib__btn"
              disabled={busy || !videoPath || videoInSong}
              onClick={() => void moveOnly()}
              title="Move the video into the song folder as video.<ext>"
            >
              Move video only  Ctrl+F4
            </button>
            <button type="button" className="lib__btn" onClick={clear}>
              Clear  Ctrl+F5
            </button>
          </div>
          {/* Raising the delay plays a later point of the video, so the video moves ahead. */}
          <div className={`vs__way ${previewing ? 'vs__way--on' : ''}`} title="Delay = video time − audio time">
            <span>
              {split ? 'Hear the left speaker (video) first?' : 'Video ahead of the song?'} Press <kbd>−</kbd>
            </span>
            <span>
              {split ? 'Hear the right speaker (song) first?' : 'Video behind the song?'} Press <kbd>+</kbd>
            </span>
            {split ? null : <span className="vs__dim">Can’t tell which is first? Turn on Split L/R.</span>}
          </div>
          <div className="vs__checks">
            <label className="vs__check">
              <input
                type="checkbox"
                checked={moveIt}
                onChange={(e) => {
                  setMoveIt(e.target.checked)
                  void window.api.songDbSetSetting('syncMove', e.target.checked ? '1' : '0')
                }}
              />
              Move video into song folder on save
            </label>
            <label className="vs__check">
              <input
                type="checkbox"
                checked={backup}
                onChange={(e) => {
                  setBackup(e.target.checked)
                  void window.api.songDbSetSetting('syncBackup', e.target.checked ? '1' : '0')
                }}
              />
              Back up song.ini first
            </label>
            <label className="vs__check">
              <input
                type="checkbox"
                checked={autoOnOpen}
                onChange={(e) => {
                  setAutoOnOpen(e.target.checked)
                  void window.api.songDbSetSetting('syncAutoDetect', e.target.checked ? '1' : '0')
                }}
              />
              Auto-detect when a song opens
            </label>
            {queue ? (
              <label className="vs__check">
                <input type="checkbox" checked={queue.autoNext} onChange={(e) => queue.setAutoNext(e.target.checked)} />
                Go to the next song after saving
              </label>
            ) : null}
            <button type="button" className="sdb__clear" onClick={() => window.api.syncOpenLog()}>
              Open delay log
            </button>
          </div>
          {status ? <div className={`vs__status vs__status--${status.kind}`}>{status.text}</div> : null}
          {auto.result ? (
            <div className="vs__auto">
              <span className={`vs__conf vs__conf--${auto.result.confidence}`}>{auto.result.confidence} confidence</span>
              <span>
                Best match <strong>{auto.result.delayMs} ms</strong>
              </span>
              <span className="vs__dim" title="Best delay found in three separate parts of the song">
                Parts of the song: {auto.result.sectionsMs.map((x) => (x === null ? '–' : `${x}`)).join(' / ')} ms
              </span>
              {auto.result.confidence === 'low' ? (
                <button type="button" className="sdb__clear" onClick={() => setDelay(auto.result!.delayMs)}>
                  Use best guess anyway
                </button>
              ) : null}
            </div>
          ) : null}
          {auto.needFfmpeg ? (
            <div className="vs__auto">
              <button
                type="button"
                className="lib__btn lib__btn--accent"
                onClick={async () => {
                  try {
                    const p = await window.api.syncPickFfmpeg()
                    if (p) {
                      setAuto((a) => ({ ...a, needFfmpeg: false }))
                      void runAuto()
                    }
                  } catch (e) {
                    say(userMsg(e), 'err')
                  }
                }}
              >
                Find ffmpeg.exe…
              </button>
              <span className="vs__dim">You only need to do this once. ffmpeg is free from ffmpeg.org (or: winget install ffmpeg).</span>
            </div>
          ) : null}
        </footer>
      </div>
      {picker ? (
        <SongPicker
          title="Sync this video to which song?"
          initialQuery={song ? `${stripTags(song.artist)} ${stripTags(song.title)}` : ''}
          onPick={changeSong}
          onClose={() => setPicker(false)}
        />
      ) : null}
    </div>
  )
}

// ── Queue ──────────────────────────────────────────────────────────────────

export interface SyncQueueItem {
  songAbs: string
  videoPath: string | null
  suggestion?: AutoSyncResult | null
}

/** Several songs one after another; after Save it moves on to the next. */
export function VideoSyncQueue({ items, onClose }: { items: SyncQueueItem[]; onClose: (msg?: string) => void }): JSX.Element {
  const [idx, setIdx] = useState(0)
  const [autoNext, setAutoNextState] = useState(true)
  const [carry, setCarry] = useState<string | null>(null)

  useEffect(() => {
    void window.api.songDbGetSetting('syncAutoNext').then((v) => setAutoNextState(v !== '0'))
  }, [])
  const setAutoNext = (v: boolean): void => {
    setAutoNextState(v)
    void window.api.songDbSetSetting('syncAutoNext', v ? '1' : '0')
  }

  const item = items[idx]
  if (!item) return <></>
  return (
    <VideoSyncDialog
      key={`${idx}:${item.songAbs}`}
      songAbs={item.songAbs}
      videoPath={item.videoPath}
      onClose={() => onClose()}
      initialStatus={carry}
      suggestion={item.suggestion ?? null}
      queue={{
        pos: idx + 1,
        total: items.length,
        autoNext,
        setAutoNext,
        onDone: (msg) => onClose(msg),
        onPrev: () => {
          setCarry(null)
          setIdx((i) => Math.max(0, i - 1))
        },
        onNext: (msg) => {
          setCarry(msg ?? null)
          setIdx((i) => Math.min(items.length - 1, i + 1))
        }
      }}
    />
  )
}
