// Worker thread for auto-sync analysis (see autosync.ts / autosyncCore.ts).
import { parentPort } from 'worker_threads'
import { analyse } from './autosyncCore'

parentPort?.on('message', (m: { id: number; song: Float32Array; video: Float32Array }) => {
  try {
    parentPort?.postMessage({ id: m.id, result: analyse(m.song, m.video) })
  } catch (e) {
    parentPort?.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) })
  }
})
