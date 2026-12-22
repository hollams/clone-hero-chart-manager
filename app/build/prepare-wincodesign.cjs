// electron-builder needs its "winCodeSign" tools to set the icon and name of
// the .exe. The archive also holds macOS files with symbolic links, which
// Windows refuses to create without Developer Mode or admin rights, so the
// build stops before making an installer. This unpacks the same archive into
// electron-builder's cache without the macOS files; it then finds it there.
const { createHash } = require('crypto')
const { execFileSync } = require('child_process')
const { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('fs')
const { join } = require('path')

const NAME = 'winCodeSign-2.6.0'
const URL = `https://github.com/electron-userland/electron-builder-binaries/releases/download/${NAME}/${NAME}.7z`
const SHA512 = '6LQI2d9BPC3Xs0ZoTQe1o3tPiA28c7+PY69Q9i/pD8lY45psMtHuLwv3vRckiVr3Zx1cbNyLlBR8STwCdcHwtA=='

const good = (buf) => createHash('sha512').update(buf).digest('base64') === SHA512

async function main() {
  if (process.platform !== 'win32') return
  const cache = process.env.ELECTRON_BUILDER_CACHE || join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache')
  const dir = join(cache, 'winCodeSign')
  const target = join(dir, NAME)
  if (existsSync(target)) return
  mkdirSync(dir, { recursive: true })

  // An earlier failed build leaves the archive behind; use that if it's intact.
  let archive = readdirSync(dir).filter((n) => n.endsWith('.7z')).map((n) => join(dir, n)).find((p) => good(readFileSync(p)))
  const downloaded = !archive
  if (!archive) {
    console.log(`Downloading ${NAME}...`)
    const res = await fetch(URL)
    if (!res.ok) throw new Error(`Couldn't download ${URL} (${res.status})`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!good(buf)) throw new Error(`${NAME} didn't match its checksum`)
    archive = join(dir, `${NAME}.download.7z`)
    writeFileSync(archive, buf)
  }
  const tmp = `${target}.tmp`
  rmSync(tmp, { recursive: true, force: true })
  execFileSync(require('7zip-bin').path7za, ['x', '-y', '-bd', '-x!darwin', `-o${tmp}`, archive], { stdio: ['ignore', 'ignore', 'inherit'] })
  renameSync(tmp, target)
  if (downloaded) rmSync(archive, { force: true })
  console.log(`${NAME} is ready.`)
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
