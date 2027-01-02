// Regression tests: downloads stay in their folder, and a failed or unusual
// write never costs the user a video, a song.ini or their settings.
import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs, { promises as fsp } from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'

const root = fs.mkdtempSync(join(process.env.CHM_TEST_ROOT as string, 'safety-'))
const data = (process.env.CHM_TEST_DATA = join(root, 'data'))
// The app's temp folder is inside root too, so an escape can't land elsewhere.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = join(root, 'a', 'b', 'tmp')
const songs = join(root, 'Songs')
for (const d of [data, process.env.TEMP, songs]) fs.mkdirSync(d, { recursive: true })
const cfg = join(data, 'config.json')
fs.writeFileSync(cfg, JSON.stringify({ songsDir: songs }))

import { guessFileName } from '../src/main/core/download'
import { jobManager } from '../src/main/core/jobs'
import { applyDelay, moveVideoIntoSong } from '../src/main/core/delaysync'
import { readSongMeta, writeSongMeta } from '../src/main/core/songmeta'
import { libReadMeta } from '../src/main/core/librarymgr'
import type { SongResult } from '../src/shared/types'

const real = { rename: fsp.rename, copyFile: fsp.copyFile, readFile: fsp.readFile, unlink: fsp.unlink, writeFile: fsp.writeFile }
afterEach(() => void Object.assign(fsp, real))
const fail = (code: string): Error => Object.assign(new Error(code), { code })

let n = 0
function song(ini: string | Buffer, files: Record<string, string> = {}): string {
  const d = join(songs, `Artist - Song ${++n}`)
  fs.mkdirSync(d)
  fs.writeFileSync(join(d, 'song.ini'), ini)
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(join(d, k), v)
  return d
}
const ini = (d: string): Buffer => fs.readFileSync(join(d, 'song.ini'))
const videos = (d: string): Record<string, string> =>
  Object.fromEntries(fs.readdirSync(d).filter((f) => f.startsWith('video')).map((f) => [f, fs.readFileSync(join(d, f), 'utf8')]))

// ── Downloads ──
test('a file name from a link never contains a path', () => {
  for (const [url, want] of [
    ['https://x.test/..%5C..%5Cevil.bat', '.._.._evil.bat'],
    ['https://x.test/..%2F..%2Fevil.bat', '.._.._evil.bat'],
    ['https://x.test/C%3A%5Cevil.bat', 'C__evil.bat'],
    ['https://x.test/%2E%2E%20', 'download'],
    ['https://x.test/files/My%20Song.zip?x=1', 'My Song.zip'],
    ['https://x.test/', 'download'],
    ['not a link', 'download']
  ]) assert.equal(guessFileName(url), want, url)
})

test('a download cannot be written outside its temp folder', async () => {
  const srv = http.createServer((_q, r) => void r.end('PLANTED')).listen(0, '127.0.0.1')
  await new Promise((r) => srv.once('listening', r))
  const stage = await new Promise<string>((done) => {
    const seen = (j: { stage: string }): void => {
      if (!['done', 'error', 'canceled'].includes(j.stage)) return
      jobManager.off('update', seen)
      done(j.stage)
    }
    jobManager.on('update', seen)
    jobManager.enqueue({
      title: 't', artist: 'a', gameFormats: [], difficulties: {},
      downloadUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/..%5C..%5Cescaped.bat`
    } as unknown as SongResult)
  })
  srv.closeAllConnections()
  srv.close()
  assert.equal(stage, 'error') // "PLANTED" isn't a song
  // (inside the temp folder is fine: the app is about to clean that up)
  const out = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.includes('escaped'))
  assert.deepEqual(out.filter((f) => !join(root, f).startsWith(join(process.env.TEMP as string, 'chsd-'))), [])
})

// ── Moving videos ──
const loose = (): string => {
  const v = join(root, `new${++n}.mp4`)
  fs.writeFileSync(v, 'NEW VIDEO')
  return v
}
const otherDrive = (v: string): void => {
  fsp.rename = (async (a: string, b: string) => {
    if (a === v) throw fail('EXDEV')
    return real.rename(a, b)
  }) as typeof fsp.rename
}

test('a full disk while copying a video leaves the song as it was', async () => {
  const d = song('[song]\n', { 'video.mp4': 'MY VIDEO' })
  const v = loose()
  otherDrive(v)
  fsp.copyFile = (async (_a: string, b: string) => {
    fs.writeFileSync(b, 'NEW')
    throw fail('ENOSPC')
  }) as typeof fsp.copyFile
  await assert.rejects(moveVideoIntoSong(v, d), /ENOSPC/)
  assert.deepEqual(videos(d), { 'video.mp4': 'MY VIDEO' })
  assert.equal(fs.readFileSync(v, 'utf8'), 'NEW VIDEO')
})

test('a video moves in from another drive and the old one is kept', async () => {
  const d = song('[song]\n', { 'video.mp4': 'MY VIDEO' })
  const v = loose()
  otherDrive(v)
  await moveVideoIntoSong(v, d)
  assert.deepEqual(videos(d), { 'video.mp4': 'NEW VIDEO', 'video.previous.mp4': 'MY VIDEO' })
  assert.equal(fs.existsSync(v), false)
})

test('a busy original is waited for without copying it again', async () => {
  const d = song('[song]\n')
  const v = loose()
  otherDrive(v)
  let copies = 0
  let busy = 3
  fsp.copyFile = (async (a: string, b: string) => (copies++, real.copyFile(a, b))) as typeof fsp.copyFile
  fsp.unlink = (async (p: string) => {
    if (busy-- > 0) throw fail('EBUSY')
    return real.unlink(p)
  }) as typeof fsp.unlink
  await moveVideoIntoSong(v, d)
  assert.equal(copies, 1)
  assert.deepEqual(videos(d), { 'video.mp4': 'NEW VIDEO' })
  assert.equal(fs.existsSync(v), false)
})

test('an original that stays locked is put back to how it was', async () => {
  const d = song('[song]\n', { 'video.mp4': 'MY VIDEO' })
  const v = loose()
  otherDrive(v)
  fsp.unlink = (async () => {
    throw fail('EBUSY')
  }) as typeof fsp.unlink
  await assert.rejects(moveVideoIntoSong(v, d), /EBUSY/)
  assert.deepEqual(videos(d), { 'video.mp4': 'MY VIDEO' })
  assert.equal(fs.readFileSync(v, 'utf8'), 'NEW VIDEO')
})

// ── song.ini ──
test('editing details while song.ini is locked changes nothing', async () => {
  const d = song('[song]\nname = F\ndiff_drums = 4\n')
  const before = ini(d)
  fsp.readFile = (async () => {
    throw fail('EBUSY')
  }) as unknown as typeof fsp.readFile
  await assert.rejects(writeSongMeta(d, { genre: 'Rock' }), /EBUSY/)
  // The editor must not open with blank fields, which would then be saved.
  await assert.rejects(libReadMeta(d.slice(songs.length + 1)), /EBUSY/)
  Object.assign(fsp, real)
  assert.deepEqual(ini(d), before)
})

test('a song without song.ini still gets one', async () => {
  const d = song('')
  fs.rmSync(join(d, 'song.ini'))
  await writeSongMeta(d, { name: 'New' })
  assert.match(ini(d).toString(), /^\[Song\]\nname = New/)
})

test('accents survive opening and saving the details editor', async () => {
  const text = '[song]\r\nname = Pi\u00f1ata \u2019s\r\nartist = M\u00fa\r\ngenre = x\r\n'
  const cp1252 = Buffer.from(text.replace('\u2019', '\x92'), 'latin1')
  for (const [what, buf, out] of [
    ['cp1252', cp1252, (s: string) => Buffer.from(s.replace('\u2019', '\x92'), 'latin1')],
    ['utf8', Buffer.from(text), (s: string) => Buffer.from(s)],
    ['utf8 bom', Buffer.from('\ufeff' + text), (s: string) => Buffer.from('\ufeff' + s)],
    ['utf16', Buffer.from('\ufeff' + text, 'utf16le'), (s: string) => Buffer.from('\ufeff' + s, 'utf16le')]
  ] as [string, Buffer, (s: string) => Buffer][]) {
    const d = song(buf)
    const meta = await readSongMeta(d)
    assert.equal(meta.name, 'Pi\u00f1ata \u2019s', what)
    await writeSongMeta(d, { ...meta, genre: 'Rock' })
    assert.deepEqual(ini(d), out(text.replace('genre = x', 'genre = Rock')), what)
  }
})

test('a name that old files cannot hold turns the file into UTF-8', async () => {
  const d = song(Buffer.from('[song]\nname = Pi\xf1ata\n', 'latin1'))
  await writeSongMeta(d, { artist: '\u65e5\u672c' })
  assert.equal(ini(d).toString('utf8'), '[song]\nartist = \u65e5\u672c\nname = Pi\u00f1ata\n')
})

test('an empty field does not take the next line', async () => {
  const d = song('[song]\r\nalbum =\r\ngenre = Rock\r\n')
  assert.deepEqual(await readSongMeta(d), { album: '', genre: 'Rock' })
})

test('a failed write of the delay leaves song.ini whole', async () => {
  const d = song('[song]\nname = F\n')
  const before = ini(d)
  fsp.writeFile = (async (p: string) => {
    fs.writeFileSync(p, '[so')
    throw fail('ENOSPC')
  }) as unknown as typeof fsp.writeFile
  await assert.rejects(applyDelay(d, 100, 0, true), /ENOSPC/)
  assert.deepEqual(ini(d), before)
  assert.deepEqual(fs.readdirSync(d).sort(), ['song.ini', 'song.ini.bak'])
})

test('saving the delay keeps every other byte', async () => {
  const d = song(Buffer.from('[song]\r\nname = Pi\xf1ata\r\nvideo_start_time = 5\r\n', 'latin1'))
  await applyDelay(d, 100, 0, false)
  assert.equal(ini(d).toString('latin1'), '[song]\r\nname = Pi\xf1ata\r\nvideo_start_time = 100\r\n')
})
