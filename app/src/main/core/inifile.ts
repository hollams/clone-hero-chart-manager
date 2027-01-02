// Reading and writing song.ini safely (YARG additions).
//  - old files in Windows-1252 and UTF-16 are read correctly and written back
//    in their own encoding
//  - files are replaced in one step, so a crash or full disk can't leave half a file

import { promises as fsp } from 'fs'

type Encoding = 'utf8' | 'utf8-bom' | 'utf16le' | 'cp1252'

export interface IniText {
  text: string
  encoding: Encoding
}

/**
 * Windows-1252 is Latin-1 except for bytes 0x80–0x9F. Spelled out because
 * TextDecoder('windows-1252') in Electron's Node returns plain Latin-1. The
 * five unused bytes map to themselves, so every file survives a round trip.
 */
const HIGH = '\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178'
const CP1252 = new Map<string, number>()
for (let b = 0; b < 256; b++) CP1252.set(b >= 0x80 && b < 0xa0 ? HIGH[b - 0x80] : String.fromCharCode(b), b)

export function decodeIni(buf: Buffer): IniText {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le', 2), encoding: 'utf16le' }
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? buf.subarray(3) : buf)
    return { text, encoding: bom ? 'utf8-bom' : 'utf8' }
  } catch {
    return { text: buf.toString('latin1').replace(/[\x80-\x9f]/g, (c) => HIGH[c.charCodeAt(0) - 0x80]), encoding: 'cp1252' }
  }
}

export function encodeIni({ text, encoding }: IniText): Buffer {
  if (encoding === 'utf16le') return Buffer.from('\ufeff' + text, 'utf16le')
  if (encoding === 'cp1252') {
    const bytes = [...text].map((c) => CP1252.get(c))
    if (bytes.every((b): b is number => b !== undefined)) return Buffer.from(bytes)
    // Something new doesn't exist in Windows-1252 (e.g. Japanese): the whole file becomes UTF-8.
    return Buffer.from(text, 'utf-8')
  }
  return Buffer.from((encoding === 'utf8-bom' ? '\ufeff' : '') + text, 'utf-8')
}

/** Throws when the file is missing or can't be read. */
export async function readIni(path: string): Promise<IniText> {
  return decodeIni(await fsp.readFile(path))
}

/** Value of a key; an empty one is '' (not the next line). */
export function iniValue(text: string, key: string): string | undefined {
  return new RegExp(`^[ \\t]*${key}[ \\t]*=(.*)$`, 'im').exec(text)?.[1].trim()
}

/** Replace a file in one step: the old one stays complete until the new one is. */
export async function replaceFile(path: string, data: Buffer): Promise<void> {
  const tmp = `${path}.tmp`
  try {
    await fsp.writeFile(tmp, data)
    for (let attempt = 0; ; attempt++) {
      try {
        return await fsp.rename(tmp, path)
      } catch (e) {
        // Virus scanners and the game can hold the file for a moment.
        const code = (e as NodeJS.ErrnoException).code
        if (attempt >= 10 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw e
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}
