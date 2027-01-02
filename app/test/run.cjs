// npm test: bundles test/*.test.ts and runs them with Electron's own Node
// (better-sqlite3 is built for it). Tests only use new temporary folders.
const { spawnSync } = require('child_process')
const { mkdtempSync, readdirSync, rmSync } = require('fs')
const { tmpdir } = require('os')
const { join } = require('path')
const { buildSync } = require('esbuild')

const only = process.argv[2] // e.g. npm test -- safety
const files = readdirSync(__dirname).filter((f) => f.endsWith('.test.ts') && (!only || f.includes(only)))
if (!files.length) {
  console.error('No matching tests')
  process.exit(1)
}
const out = mkdtempSync(join(tmpdir(), 'chm-test-'))
let code = 1
try {
  buildSync({
    entryPoints: [...files, 'config-module.ts'].map((f) => join(__dirname, f)),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: out,
    outExtension: { '.js': '.cjs' },
    alias: {
      electron: join(__dirname, 'electron-stub.cjs'),
      'better-sqlite3': join(__dirname, '../node_modules/better-sqlite3')
    },
    external: ['*.node'],
    define: { 'import.meta.url': '""' },
    logLevel: 'error'
  })
  const r = spawnSync(require('electron'), ['--test', ...files.map((f) => join(out, f.replace(/\.ts$/, '.cjs')))], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CHM_TEST_ROOT: out }
  })
  if (r.error) console.error(r.error)
  code = r.status ?? 1
} finally {
  rmSync(out, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(code)
