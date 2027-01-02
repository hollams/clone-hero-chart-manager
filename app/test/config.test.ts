// Regression tests: a damaged settings file must not lose the Songs folder.
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import { join } from 'path'

let n = 0
let data = ''
type Config = typeof import('../src/main/core/config')
/** The module remembers the settings, so each "start of the app" loads it again. */
function start(): Config {
  const key = join(process.env.CHM_TEST_ROOT as string, 'config-module.cjs')
  delete require.cache[key]
  return require(key)
}
const file = (f: string): string => join(data, f)
const songsDir = (f: string): string => JSON.parse(fs.readFileSync(file(f), 'utf8')).songsDir
const GOOD = JSON.stringify({ songsDir: 'H:\\Yarg', extraFolders: ['X:\\More'] })

beforeEach(() => {
  data = process.env.CHM_TEST_DATA = join(process.env.CHM_TEST_ROOT as string, `config-${++n}`)
  fs.mkdirSync(data)
})

test('a cut-off settings file is restored from the backup', () => {
  fs.writeFileSync(file('config.json'), GOOD)
  assert.equal(start().getConfig().songsDir, 'H:\\Yarg')
  const damaged = GOOD.slice(0, 20)
  for (const bad of [damaged, '', 'null', '\0\0\0']) {
    fs.writeFileSync(file('config.json'), bad)
    const c = start()
    assert.equal(c.getConfig().songsDir, 'H:\\Yarg')
    assert.deepEqual(c.getConfig().extraFolders, ['X:\\More'])
    assert.match(c.configProblem() ?? '', /backup/)
    assert.equal(fs.readFileSync(file('config.damaged.json'), 'utf8'), bad)
    c.setConfig({ showTips: false })
    assert.equal(songsDir('config.json'), 'H:\\Yarg')
  }
})

test('without a backup the damaged file is kept and the user is told', () => {
  fs.writeFileSync(file('config.json'), GOOD.slice(0, 20))
  const c = start()
  c.getConfig()
  assert.match(c.configProblem() ?? '', /Songs folder/)
  c.setConfig({ showTips: false })
  assert.equal(fs.readFileSync(file('config.damaged.json'), 'utf8'), GOOD.slice(0, 20))
})

test('a first start and a normal start report nothing', () => {
  const c = start()
  c.getConfig()
  assert.equal(c.configProblem(), null)
  c.setConfig({ songsDir: 'H:\\Yarg' })
  const d = start()
  assert.equal(d.getConfig().songsDir, 'H:\\Yarg')
  assert.equal(d.configProblem(), null)
  assert.deepEqual(fs.readdirSync(data).sort(), ['config.backup.json', 'config.json'])
})
