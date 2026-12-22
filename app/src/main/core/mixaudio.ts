// Full-mix audio for the video sync screen (YARG additions). Charts with
// separate tracks keep only the backing in song.ogg, so the sync screen plays
// a temporary mix of every track instead: made once with ffmpeg, cached in
// the temp folder, and served through chm-video:// (see localvideo.ts).

import { createHash } from 'crypto'
import { spawn } from 'child_process'
import { existsSync, promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { extname, join } from 'path'
import { amixFilter, findFfmpeg } from './autosync'
import { allowVideoFile } from './localvideo'

const AUDIO_EXT = ['.ogg', '.opus', '.mp3', '.wav', '.flac']
const DIR = join(tmpdir(), 'chm-yarg-mix')
const KEEP = 6

export async function songTracks(songAbs: string): Promise<string[]> {
  const names = await fsp.readdir(songAbs)
  return names
    .filter((n) => AUDIO_EXT.includes(extname(n).toLowerCase()) && !/^(preview|crowd)/i.test(n))
    .map((n) => join(songAbs, n))
}

const building = new Map<string, Promise<string>>()

/** Path of a WAV with all of the song's tracks mixed (made if needed). */
export function makeMix(songAbs: string): Promise<string> {
  // The sync screen can ask twice at once (re-renders); build only once.
  const key = songAbs.toLowerCase()
  let p = building.get(key)
  if (!p) {
    p = buildMix(songAbs).finally(() => building.delete(key))
    building.set(key, p)
  }
  return p
}

async function buildMix(songAbs: string): Promise<string> {
  const tracks = await songTracks(songAbs)
  if (!tracks.length) throw new Error('No audio files in the song folder')
  const stats = await Promise.all(tracks.map((t) => fsp.stat(t)))
  const key = createHash('sha1')
    .update(tracks.map((t, i) => `${t}|${stats[i].size}|${stats[i].mtimeMs}`).join('\n'))
    .digest('hex')
    .slice(0, 16)
  await fsp.mkdir(DIR, { recursive: true })
  const out = join(DIR, `${key}.wav`)
  if (!existsSync(out)) {
    const ff = await findFfmpeg()
    if (!ff) throw new Error('FFMPEG_NOT_FOUND: ffmpeg was not found on this PC')
    const tmp = out + '.part.wav'
    const args = ['-v', 'error', '-nostdin', '-y']
    for (const t of tracks) args.push('-i', t)
    if (tracks.length > 1) args.push('-filter_complex', await amixFilter(ff, tracks.length))
    args.push('-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', tmp)
    await new Promise<void>((res, rej) => {
      const p = spawn(ff, args, { windowsHide: true })
      let err = ''
      p.stderr.on('data', (c: Buffer) => (err += c.toString()))
      p.on('error', rej)
      p.on('exit', (code) => (code === 0 ? res() : rej(new Error(err.trim().split('\n').pop() || `ffmpeg exited with ${code}`))))
    })
    await fsp.rename(tmp, out)
    void prune()
  }
  // Mark it as recently used so it isn't the one pruned next.
  const now = new Date()
  await fsp.utimes(out, now, now).catch(() => {})
  allowVideoFile(out)
  return out
}

/** Keep only the most recent few mixes. */
async function prune(): Promise<void> {
  try {
    const files = (await fsp.readdir(DIR)).filter((f) => f.endsWith('.wav'))
    const st = await Promise.all(files.map(async (f) => ({ f, t: (await fsp.stat(join(DIR, f))).mtimeMs })))
    st.sort((a, b) => b.t - a.t)
    for (const x of st.slice(KEEP)) await fsp.unlink(join(DIR, x.f)).catch(() => {})
  } catch {
    /* best effort */
  }
}
