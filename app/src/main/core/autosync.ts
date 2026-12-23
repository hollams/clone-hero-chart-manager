// Auto-detect the video delay (YARG additions).
//
// Pulls the soundtrack out of the video and the song audio with ffmpeg (8 kHz
// mono), turns each into an onset envelope (where notes and beats hit, which
// survives different mixes, EQ and volume), and cross-correlates the two over
// every possible offset. Talking intros or extra footage don't matter: the
// best match is where the music lines up, and that offset is the delay.
// Three sections of the song are then checked on their own; if they disagree
// the video probably has cuts or a different edit.

import { app, dialog, type BrowserWindow } from 'electron'
import { spawn } from 'child_process'
import { existsSync, promises as fsp } from 'fs'
import { extname, join } from 'path'
import { Worker } from 'worker_threads'
import type { AutoSyncResult } from '../../shared/types'
import { SR } from './autosyncCore'
import { getSetting, setSetting } from './songdb'

// ── ffmpeg ─────────────────────────────────────────────────────────────────

function runOk(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((res) => {
    try {
      const p = spawn(cmd, args, { stdio: 'ignore', windowsHide: true })
      p.on('error', () => res(false))
      p.on('exit', (c) => res(c === 0))
    } catch {
      res(false)
    }
  })
}

/** ffmpeg from the setting, PATH, or the usual install places. */
export async function findFfmpeg(): Promise<string | null> {
  const saved = getSetting('ffmpegPath')
  if (saved && existsSync(saved)) return saved
  if (await runOk('ffmpeg', ['-version'])) return 'ffmpeg'
  const local = process.env.LOCALAPPDATA ?? ''
  const guesses = [
    join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
    join(process.env.USERPROFILE ?? '', 'scoop', 'shims', 'ffmpeg.exe'),
    join(app.getPath('userData'), 'ffmpeg.exe')
  ]
  for (const g of guesses) if (g && existsSync(g) && (await runOk(g, ['-version']))) return g
  return null
}

export async function pickFfmpeg(win: BrowserWindow | undefined): Promise<string | null> {
  const r = await dialog.showOpenDialog(win as BrowserWindow, {
    title: 'Find ffmpeg.exe',
    message: 'Auto-detect needs ffmpeg to read the sound from videos. Pick ffmpeg.exe (you only need to do this once).',
    properties: ['openFile'],
    filters: [{ name: 'ffmpeg', extensions: ['exe', '*'] }]
  })
  if (r.canceled || !r.filePaths[0]) return null
  if (!(await runOk(r.filePaths[0], ['-version']))) throw new Error("That file doesn't run as ffmpeg")
  setSetting('ffmpegPath', r.filePaths[0])
  return r.filePaths[0]
}

const normalizeSupport = new Map<string, Promise<boolean>>()

/**
 * The filter that adds tracks together at full volume. The `normalize` option
 * only exists in ffmpeg 7 and later; older builds scale every input by 1/N, so
 * there the sum is brought back up with volume=N.
 */
export async function amixFilter(ff: string, n: number): Promise<string> {
  let known = normalizeSupport.get(ff)
  if (!known) {
    known = new Promise<boolean>((res) => {
      try {
        const p = spawn(ff, ['-hide_banner', '-h', 'filter=amix'], { windowsHide: true })
        let out = ''
        p.stdout.on('data', (c: Buffer) => (out += c.toString()))
        p.on('error', () => res(false))
        p.on('close', () => res(/\bnormalize\b/.test(out)))
      } catch {
        res(false)
      }
    })
    normalizeSupport.set(ff, known)
  }
  return (await known)
    ? `amix=inputs=${n}:normalize=0:duration=longest`
    : `amix=inputs=${n}:duration=longest,volume=${n}`
}

/** Decode inputs (mixed together) to 8 kHz mono float samples. */
async function decode(ff: string, inputs: string[], maxSeconds: number | null): Promise<Float32Array> {
  const mixer = inputs.length > 1 ? await amixFilter(ff, inputs.length) : null
  return new Promise((res, rej) => {
    const args = ['-v', 'error', '-nostdin']
    for (const i of inputs) args.push('-i', i)
    if (mixer) args.push('-filter_complex', mixer)
    args.push('-vn', '-ac', '1', '-ar', String(SR))
    if (maxSeconds) args.push('-t', String(Math.ceil(maxSeconds)))
    args.push('-f', 'f32le', '-')
    const p = spawn(ff, args, { windowsHide: true })
    const chunks: Buffer[] = []
    let err = ''
    p.stdout.on('data', (c: Buffer) => chunks.push(c))
    p.stderr.on('data', (c: Buffer) => (err += c.toString()))
    p.on('error', rej)
    // 'close', not 'exit': output can still be arriving when ffmpeg exits.
    p.on('close', (code) => {
      const buf = Buffer.concat(chunks)
      if (code !== 0 && buf.length < SR * 4) {
        // No audio stream at all (e.g. a video-only file).
        if (/does not contain any stream|matches no streams|Error opening output files|Invalid argument/i.test(err)) {
          return rej(new Error('This file has no sound track to match'))
        }
        return rej(new Error(err.trim().split('\n').pop() || `ffmpeg exited with ${code}`))
      }
      const out = new Float32Array(buf.length >> 2)
      for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4)
      res(out)
    })
  })
}

// ── Worker ───────────────────────────────────────────────────────────────

// The maths takes a few seconds per song; a worker thread keeps the app
// responsive, which matters when auto-syncing hundreds of videos.
let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { res: (r: AutoSyncResult) => void; rej: (e: Error) => void }>()

function getWorker(): Worker {
  if (worker) return worker
  const w = new Worker(join(__dirname, 'autosyncworker.js'))
  w.on('message', (m: { id: number; result?: AutoSyncResult; error?: string }) => {
    const p = pending.get(m.id)
    if (!p) return
    pending.delete(m.id)
    if (m.error) p.rej(new Error(m.error))
    else p.res(m.result as AutoSyncResult)
  })
  const fail = (e: Error): void => {
    for (const p of pending.values()) p.rej(e)
    pending.clear()
    worker = null
  }
  w.on('error', fail)
  w.on('exit', (code) => code !== 0 && fail(new Error(`Analysis stopped (code ${code})`)))
  worker = w
  return w
}

function analyseInWorker(song: Float32Array, video: Float32Array): Promise<AutoSyncResult> {
  return new Promise((res, rej) => {
    const id = nextId++
    pending.set(id, { res, rej })
    getWorker().postMessage({ id, song, video }, [song.buffer as ArrayBuffer, video.buffer as ArrayBuffer])
  })
}

// ── Public ─────────────────────────────────────────────────────────────────

async function songAudioInputs(songAbs: string): Promise<string[]> {
  const names = await fsp.readdir(songAbs)
  const audio = names.filter((n) => ['.ogg', '.opus', '.mp3', '.wav', '.flac'].includes(extname(n).toLowerCase()) && !/^(preview|crowd)/i.test(n))
  // Mix every track, as YARG plays them. In charts with separate tracks
  // (e.g. Rock Band conversions) song.ogg is only the backing track, and
  // matching against it alone fails.
  return audio.map((n) => join(songAbs, n))
}

export async function autoDetectDelay(songAbs: string, videoAbs: string, ffmpeg: string): Promise<AutoSyncResult> {
  const t0 = Date.now()
  const inputs = await songAudioInputs(songAbs)
  if (!inputs.length) throw new Error('No audio files in the song folder')
  const song = await decode(ffmpeg, inputs, null)
  const songSec = song.length / SR
  if (songSec < 10) throw new Error('The song audio is too short to match')
  // Room for long intros and outros in the video.
  const video = await decode(ffmpeg, [videoAbs], songSec + 300)
  if (video.length < SR * 10) throw new Error("Couldn't read any sound from the video")
  const r = await analyseInWorker(song, video)
  return { ...r, ms: Date.now() - t0 }
}
