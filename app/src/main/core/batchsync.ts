// Batch auto-sync (YARG additions): auto-detect the delay for many songs in a
// row. High-confidence results can be saved straight away (delay written,
// video moved in); everything else is left for review by hand. Every save
// records what it changed so it can be undone.

import { dirname } from 'path'
import type { BatchItem, BatchOptions, BatchSaveEntry, BatchUndo, BatchUpdate, ReplacedVideo } from '../../shared/types'
import { autoDetectDelay, findFfmpeg } from './autosync'
import { applyDelay, moveVideoBack, moveVideoIntoSong, readStartTime, restoreReplaced, setStartTime } from './delaysync'
import { markVerified, rescanFolders, setSynced } from './songdb'
import { forgetVideo, scanVideos } from './videolib'

let running = false
let cancel = false

export function isBatchRunning(): boolean {
  return running
}

export function cancelBatch(): void {
  cancel = true
}

/** Save one delay (and move the video in); returns what's needed to undo it. */
async function saveOne(songAbs: string, videoPath: string | null, delayMs: number, opts: { move: boolean; backup: boolean }): Promise<BatchUndo> {
  const prevStart = await readStartTime(songAbs)
  // Move the video first: if that fails nothing has been changed yet. If
  // writing the delay then fails, the video goes back where it was.
  let movedTo: string | null = null
  let replaced: ReplacedVideo[] = []
  if (videoPath && opts.move && dirname(videoPath).toLowerCase() !== songAbs.toLowerCase()) {
    const moved = await moveVideoIntoSong(videoPath, songAbs)
    movedTo = moved.target
    replaced = moved.replaced
  }
  try {
    await applyDelay(songAbs, delayMs, 0, opts.backup)
  } catch (e) {
    if (movedTo && videoPath) {
      try {
        await moveVideoBack(movedTo, videoPath)
        await restoreReplaced(replaced)
      } catch (back) {
        const why = (x: unknown): string => (x instanceof Error ? x.message : String(x))
        throw new Error(`${why(e)}. The video couldn't be put back either (${why(back)}); look in ${songAbs}`)
      }
    }
    throw e
  }
  if (movedTo && videoPath) forgetVideo(videoPath)
  setSynced(songAbs, 'auto', delayMs)
  // The save is done; a failed refresh of the list must not hide the undo info.
  await rescanFolders([songAbs]).catch(() => {})
  return { songAbs, prevStart, videoFrom: movedTo ? videoPath : null, videoTo: movedTo, replaced }
}

/** Save the results you ticked after a batch run. */
export async function saveChecked(
  entries: BatchSaveEntry[],
  opts: { move: boolean; backup: boolean }
): Promise<{ index: number; undo?: BatchUndo; error?: string }[]> {
  const out: { index: number; undo?: BatchUndo; error?: string }[] = []
  for (const e of entries) {
    try {
      out.push({ index: e.index, undo: await saveOne(e.songAbs, e.videoPath, e.delayMs, opts) })
    } catch (err) {
      out.push({ index: e.index, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}

let current: Promise<void> | null = null

/**
 * Start a batch. If an earlier one is still going (its window was closed or the
 * page reloaded and nobody is listening any more), stop it after the song it's
 * on and start this one, rather than refusing.
 */
export async function runBatch(items: BatchItem[], opts: BatchOptions, emit: (u: BatchUpdate) => void): Promise<void> {
  while (current) {
    cancel = true
    await current.catch(() => {})
  }
  const mine = runBatchNow(items, opts, emit)
  current = mine
  try {
    await mine
  } finally {
    if (current === mine) current = null
  }
}

async function runBatchNow(items: BatchItem[], opts: BatchOptions, emit: (u: BatchUpdate) => void): Promise<void> {
  const ff = await findFfmpeg()
  if (!ff) throw new Error('FFMPEG_NOT_FOUND: ffmpeg was not found on this PC')
  running = true
  cancel = false
  try {
    for (let i = 0; i < items.length; i++) {
      if (cancel) {
        emit({ type: 'cancelled', index: i })
        return
      }
      const it = items[i]
      emit({ type: 'start', index: i })
      if (!it.videoPath) {
        emit({ type: 'result', index: i, status: 'failed', error: 'No video for this song' })
        continue
      }
      const prevStart = await readStartTime(it.songAbs)
      try {
        const r = await autoDetectDelay(it.songAbs, it.videoPath, ff)
        // A delay that's already set and matches (high or medium) is left alone.
        if (prevStart !== null && r.confidence !== 'low' && Math.abs(r.delayMs - prevStart) < opts.minChangeMs) {
          // Already right: count it as done so it drops out of the lists.
          markVerified(it.songAbs, prevStart)
          emit({ type: 'result', index: i, status: 'unchanged', prevStart, result: r })
          continue
        }
        if (r.confidence === 'high' && opts.autoSave) {
          const undo = await saveOne(it.songAbs, it.videoPath, r.delayMs, opts)
          emit({ type: 'result', index: i, status: 'saved', prevStart, result: r, undo })
        } else {
          emit({ type: 'result', index: i, status: 'review', prevStart, result: r })
        }
      } catch (e) {
        emit({ type: 'result', index: i, status: 'failed', prevStart, error: e instanceof Error ? e.message : String(e) })
      }
    }
    emit({ type: 'done', index: items.length })
  } finally {
    running = false
  }
}

export async function undoBatchItem(u: BatchUndo): Promise<void> {
  // Files first: if a video can't be moved, the delay still fits the one in place.
  if (u.videoFrom && u.videoTo) {
    await moveVideoBack(u.videoTo, u.videoFrom)
    await restoreReplaced(u.replaced)
  }
  await setStartTime(u.songAbs, u.prevStart)
  setSynced(u.songAbs, null)
  if (u.videoFrom) await scanVideos()
  await rescanFolders([u.songAbs]).catch(() => {})
}
