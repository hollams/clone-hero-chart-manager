// Finding and downloading song videos with yt-dlp (YARG additions). The idea
// comes from CloneHeroVideoDownloader (MIT); this runs yt-dlp itself, keeps the
// original MP4 instead of re-encoding, and hands the files to auto-sync.
//
// Videos are downloaded to a temp folder first and only then put in the video
// library folder, so a half-finished file never shows up there.

import { app, net } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, promises as fsp } from 'fs'
import { join } from 'path'
import type { YtJobUpdate, YtRequest, YtResult, YtStatus } from '../../shared/types'
import { findFfmpeg } from './autosync'
import { forgetVideo, getVideoFolders, releaseVideo, scanVideos, setVideoFolders, setVideoMatch } from './videolib'

const WIN = process.platform === 'win32'
const ASSET = WIN ? 'yt-dlp.exe' : 'yt-dlp_linux'
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/'
const MAX_HEIGHT = 1080

const ownExe = (): string => join(app.getPath('userData'), ASSET)

const running = new Set<ChildProcess>()

/** yt-dlp.exe starts a second process that does the work, so stop the whole tree. */
function killTree(p: ChildProcess): void {
  if (WIN && p.pid) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill())
  else p.kill()
}
app.on('will-quit', () => running.forEach(killTree))

function run(
  cmd: string,
  args: string[],
  opts: { onLine?: (l: string) => void; started?: (p: ChildProcess) => void; timeoutMs?: number } = {}
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
    running.add(p)
    opts.started?.(p)
    const timer = opts.timeoutMs ? setTimeout(() => killTree(p), opts.timeoutMs) : null
    let out = ''
    let err = ''
    let line = ''
    p.stdout.setEncoding('utf-8')
    p.stderr.setEncoding('utf-8')
    p.stdout.on('data', (d: string) => {
      if (!opts.onLine) {
        out += d
        return
      }
      const parts = (line + d).split(/\r?\n|\r/)
      line = parts.pop() ?? ''
      parts.forEach(opts.onLine)
    })
    p.stderr.on('data', (d: string) => (err = (err + d).slice(-20000)))
    const end = (): void => {
      running.delete(p)
      if (timer) clearTimeout(timer)
    }
    p.on('error', (e) => {
      end()
      rej(e)
    })
    p.on('close', (code) => {
      end()
      res({ code, out, err })
    })
  })
}

async function versionOf(cmd: string): Promise<string | null> {
  try {
    const r = await run(cmd, ['--version'], { timeoutMs: 30000 })
    return r.code === 0 ? r.out.trim() : null
  } catch {
    return null
  }
}

let found: { path: string; version: string } | null = null
/** The app's own copy first, then one installed on the PC. */
async function findYtdlp(): Promise<{ path: string; version: string } | null> {
  if (found) return found
  for (const path of [ownExe(), 'yt-dlp']) {
    if (path === ownExe() && !existsSync(path)) continue
    const version = await versionOf(path)
    if (version) return (found = { path, version })
  }
  return null
}

/** YouTube needs yt-dlp to run some JavaScript; it accepts Deno or Node 22+. */
async function hasJsRuntime(): Promise<boolean> {
  if (await versionOf('deno')) return true
  const v = await versionOf('node')
  return !!v && Number(/^v(\d+)/.exec(v)?.[1] ?? 0) >= 22
}

export async function ytStatus(): Promise<YtStatus> {
  const [y, ff, js] = await Promise.all([findYtdlp(), findFfmpeg(), hasJsRuntime()])
  return { version: y?.version ?? null, ffmpeg: !!ff, js, folder: getVideoFolders()[0] ?? null }
}

/** Get (or update to) the latest yt-dlp from its official releases. */
export async function installYtdlp(): Promise<string> {
  const fetchOk = async (name: string): Promise<Response> => {
    const r = await net.fetch(RELEASE + name)
    if (!r.ok) throw new Error(`Couldn't download yt-dlp (${r.status})`)
    return r
  }
  const [bin, sums] = await Promise.all([
    fetchOk(ASSET).then(async (r) => Buffer.from(await r.arrayBuffer())),
    fetchOk('SHA2-256SUMS').then((r) => r.text())
  ])
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((l) => l[1] === ASSET)?.[0]
  if (!want || createHash('sha256').update(bin).digest('hex') !== want.toLowerCase()) {
    throw new Error("The yt-dlp download didn't match its checksum, so it wasn't installed. Try again.")
  }
  const tmp = `${ownExe()}.new`
  await fsp.writeFile(tmp, bin, { mode: 0o755 })
  try {
    await fsp.rename(tmp, ownExe())
  } catch (e) {
    await fsp.rm(tmp, { force: true })
    throw new Error(`Couldn't replace yt-dlp. Is a download still running? (${(e as Error).message})`)
  }
  found = null
  const y = await findYtdlp()
  if (!y) throw new Error("yt-dlp was downloaded but doesn't start on this PC")
  return y.version
}

const COMMON = ['--ignore-config', '--no-warnings', '--no-playlist', '--js-runtimes', 'deno', '--js-runtimes', 'node']

/** The part of yt-dlp's error worth showing. */
function explain(err: string): string {
  const lines = err.split(/\r?\n/).filter((l) => l.startsWith('ERROR'))
  const msg = (lines.pop() ?? err.trim().split(/\r?\n/).pop() ?? '').replace(/^ERROR:\s*/, '').replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, '')
  if (/not a bot|sign in to confirm/i.test(msg)) return 'YouTube wants a sign-in for this one. Wait a while and try again, or pick another video.'
  if (/requested format is not available/i.test(msg)) return 'No MP4 version YARG can play. Pick another video, or update yt-dlp.'
  if (/403|nsig|challenge|unable to extract/i.test(msg)) return `YouTube refused the download. Try "Update yt-dlp". (${msg.slice(0, 120)})`
  if (/getaddrinfo|name resolution|timed out|unreachable|failed to resolve/i.test(msg)) return "Couldn't reach YouTube. Check your internet connection."
  return msg.slice(0, 220) || 'yt-dlp failed'
}

export async function ytSearch(query: string): Promise<YtResult[]> {
  const y = await findYtdlp()
  if (!y) throw new Error('YTDLP_NOT_FOUND')
  const q = query.replace(/\s+/g, ' ').trim()
  if (!q) return []
  const r = await run(y.path, [...COMMON, '--flat-playlist', '-J', '--', `ytsearch8:${q}`], { timeoutMs: 60000 })
  if (r.code !== 0) throw new Error(explain(r.err))
  const data = JSON.parse(r.out) as { entries?: Record<string, unknown>[] }
  return (data.entries ?? [])
    .filter((e) => typeof e.id === 'string' && /^[\w-]{11}$/.test(e.id))
    .map((e) => ({
      id: e.id as string,
      url: `https://www.youtube.com/watch?v=${e.id as string}`,
      title: String(e.title ?? ''),
      channel: String(e.channel ?? e.uploader ?? ''),
      seconds: typeof e.duration === 'number' ? e.duration : null,
      views: typeof e.view_count === 'number' ? e.view_count : null
    }))
}

// ── Downloads (one at a time) ──────────────────────────────────────────────

interface Job {
  req: YtRequest
  notify: (u: YtJobUpdate) => void
  proc: ChildProcess | null
  cancelled: boolean
  path: string | null
}
const jobs = new Map<string, Job>()
let chain: Promise<void> = Promise.resolve()

const safeName = (s: string): string =>
  s.replace(/<[^>]*>/g, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90)

async function targetPath(req: YtRequest): Promise<string> {
  let dir = getVideoFolders()[0]
  if (!dir) {
    dir = join(app.getPath('videos'), 'YARG videos')
    await fsp.mkdir(dir, { recursive: true })
    setVideoFolders([dir])
  }
  if (!existsSync(dir)) throw new Error(`The video folder isn't there: ${dir}`)
  const base = [safeName(req.artist), safeName(req.title)].filter(Boolean).join(' - ') || 'Video'
  for (let n = 1; ; n++) {
    const p = join(dir, `${base}${n > 1 ? ` (${n})` : ''}.mp4`)
    if (!existsSync(p)) return p
  }
}

async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fsp.rename(from, to)
  } catch {
    // Another drive: copy under a temporary name, then switch it in.
    const part = `${to}.part`
    try {
      await fsp.copyFile(from, part)
      await fsp.rename(part, to)
    } catch (e) {
      await fsp.rm(part, { force: true })
      throw e
    }
  }
}

async function download(jobId: string, job: Job): Promise<void> {
  const say = (u: Omit<YtJobUpdate, 'jobId'>): void => {
    if (!job.cancelled) job.notify({ jobId, ...u })
  }
  if (job.cancelled) return
  const tmp = await fsp.mkdtemp(join(app.getPath('temp'), 'yarg-video-'))
  try {
    if (!/^https?:\/\//i.test(job.req.url)) throw new Error("That isn't a web link")
    const [y, ff] = await Promise.all([findYtdlp(), findFfmpeg()])
    if (!y) throw new Error('yt-dlp is not installed')
    if (!ff) throw new Error('ffmpeg was not found; it joins the picture and the sound')
    say({ state: 'downloading', pct: 0 })
    const h = `[height<=${MAX_HEIGHT}]`
    // H.264 + AAC in MP4: plays in YARG as it is, no re-encoding.
    const format = `bv*${h}[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b${h}[ext=mp4]`
    const r = await run(
      y.path,
      [
        ...COMMON, '-f', format, '--merge-output-format', 'mp4', '--no-mtime', '--no-part', '--newline', '--progress',
        '--progress-template', 'download:@P %(info.vcodec)s %(progress._percent_str)s',
        ...(ff === 'ffmpeg' ? [] : ['--ffmpeg-location', ff]),
        '-o', join(tmp, 'v.%(ext)s'), '--', job.req.url
      ],
      {
        started: (p) => (job.proc = p),
        onLine: (l) => {
          const m = /^@P (\S+)\s+([\d.]+)%/.exec(l)
          // The picture comes first and is nearly all of the download.
          if (m) say({ state: 'downloading', pct: m[1] === 'none' ? 95 + Number(m[2]) * 0.04 : Number(m[2]) * 0.95 })
        }
      }
    )
    job.proc = null
    if (job.cancelled) return
    const file = join(tmp, 'v.mp4')
    if (r.code !== 0 || !existsSync(file)) throw new Error(explain(r.err))
    say({ state: 'downloading', pct: 99 })
    const to = await targetPath(job.req)
    await moveFile(file, to)
    job.path = to
    if (job.cancelled) {
      await removeFile(job)
      return
    }
    setVideoMatch(to, job.req.songAbs)
    await scanVideos().catch(() => null)
    say({ state: 'done', pct: 100, path: to })
  } catch (e) {
    say({ state: 'failed', error: (e as Error).message })
  } finally {
    job.proc = null
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {})
  }
}

async function removeFile(job: Job): Promise<void> {
  if (!job.path) return
  const p = job.path
  job.path = null
  await releaseVideo(p)
  await fsp.rm(p, { force: true, maxRetries: 5, retryDelay: 200 })
  forgetVideo(p)
  setVideoMatch(p, null)
}

export function ytGet(jobId: string, req: YtRequest, notify: (u: YtJobUpdate) => void): void {
  const job: Job = { req, notify, proc: null, cancelled: false, path: null }
  jobs.set(jobId, job)
  chain = chain.then(() => download(jobId, job)).catch(() => {})
}

/** Stop a download, or delete the file it made (a wrong pick). */
export async function ytCancel(jobId: string): Promise<void> {
  const job = jobs.get(jobId)
  if (!job) return
  job.cancelled = true
  if (job.proc) killTree(job.proc)
  await removeFile(job)
  jobs.delete(jobId)
}
