// Packaging config for your own build of the app (YARG additions).
// The stock config in package.json expects things that aren't in the repo
// (native/onyx, native/7zip) and a catalog seed that takes ~7 minutes to
// make, and it publishes to the original author's GitHub, so an installed
// copy would offer to "update" to the original app and replace yours.
// This config keeps the same app and includes only what's there: 7-Zip from
// native\7zip (7z.exe and 7z.dll, needed to unpack downloaded archives), Onyx
// from native\onyx (onyx.exe and its files, needed to convert Rock Band
// songs), and the catalog seed if build\catalog-seed.db.gz exists.
const { existsSync } = require('fs')
const { join } = require('path')
const pkg = require('../package.json')

const root = join(__dirname, '..', '..')
const extra = []
const add = (from, to) => existsSync(from) && extra.push({ from, to })
add(join(__dirname, 'catalog-seed.db.gz'), 'catalog-seed.db.gz')
add(join(root, 'native', '7zip', '7z.exe'), 'tools/7z.exe')
add(join(root, 'native', '7zip', '7z.dll'), 'tools/7z.dll')
add(join(root, 'native', '7zip', '7-Zip-License.txt'), 'tools/7-Zip-License.txt')
add(join(root, 'native', 'onyx'), 'onyx')
add(join(root, 'LICENSE'), 'LICENSE.txt')
add(join(root, 'THIRD-PARTY.txt'), 'THIRD-PARTY.txt')

module.exports = {
  ...pkg.build,
  // Its own ID: with the original's, installing this would replace that app.
  appId: 'com.hollams.yargchartmanager',
  productName: 'Yarg Chart Manager',
  publish: null, // no auto-update from the original app's releases
  directories: { output: 'dist', buildResources: 'build' },
  win: { target: ['nsis', 'portable'], icon: 'build/icon.ico', extraResources: extra },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true }
}
