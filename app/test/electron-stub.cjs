// Stands in for Electron so main-process code can run without a window.
// Everything the app would store goes to CHM_TEST_DATA.
const { tmpdir } = require('os')
const noop = () => {}
module.exports = {
  app: {
    getPath: (n) => (n === 'userData' ? process.env.CHM_TEST_DATA : n === 'exe' ? process.execPath : tmpdir()),
    getVersion: () => '0.0.0',
    isPackaged: false,
    on: noop
  },
  protocol: {}, shell: {}, nativeImage: {}, dialog: {}, net: {},
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: noop, on: noop }
}
