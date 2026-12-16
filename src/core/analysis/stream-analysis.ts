import type { AudioAnchor } from '../audio/packet-reader'
import type { MixSilence } from '../audio/smart-mix'
import type { BeatAnalysisMode } from '../types'
import type { LioraAssets } from './liora'
import type { BeatCheckpointAudio, BeatAnalysisCheckpoint } from './beat-checkpoint'
import type { BeatAnalysisMetrics } from './beat-preanalysis-protocol'
import { continuousBeatCoverage } from './beat-scheduling'
import { normalizeBeatRanges, type BeatTimeline } from './beat-timeline'

export const STREAM_DURATION_LIMIT = 60 * 60
export const TIMELINE_HZ = 60
export const ROW_WIDTH = 5

export interface StreamAnalysisJob {
  type: 'stream'
  id: number
  mode: BeatAnalysisMode
  duration: number
  firstTick: number
  targetTick: number
  preview: boolean
  mix: boolean
  anchors: AudioAnchor[]
  seekableBytes?: number
  assets?: LioraAssets
  pcm?: BeatCheckpointAudio
}

export type StreamRequest =
  | StreamAnalysisJob
  | { type: 'bytes'; data: Uint8Array<ArrayBuffer> }
  | { type: 'yield' }
export type StreamResponse =
  | { type: 'read'; offset: number }
  | { type: 'patch'; first: number; values: Float32Array<ArrayBuffer>; preview: boolean }
  | {
      type: 'done'
      anchors: AudioAnchor[]
      metrics: BeatAnalysisMetrics
      mix?: MixSilence
      pcm?: BeatCheckpointAudio
    }
  | { type: 'unsupported' }
  | { type: 'error'; message: string }

/** Start at the first gap ahead. A separate completed island is immutable. */
export function planStreamRange(
  duration: number,
  playhead: number,
  buffer: number,
  saved?: BeatTimeline,
): Pick<StreamAnalysisJob, 'firstTick' | 'targetTick'> {
  const time = Math.min(duration, Math.max(0, playhead))
  const ranges = saved
    ? (saved.completedRanges ?? [
        { startSeconds: 0, endSeconds: saved.builtUntilSeconds ?? duration },
      ])
    : []
  const gap = time + continuousBeatCoverage(ranges, time, duration)
  const following = ranges.find((range) => range.startSeconds > gap + 1e-8)
  const firstTick = Math.floor(gap * TIMELINE_HZ + 1e-7)
  const targetTick = Math.ceil(
    Math.min(duration, following?.startSeconds ?? duration, time + buffer) * TIMELINE_HZ,
  )
  return { firstTick, targetTick }
}

/** Append only new rows. The overlapping interpolation sample belongs to the
 * already visible interval. Keep the large arrays in one place on the UI side. */
export function appendStreamRows(
  timeline: BeatTimeline,
  first: number,
  values: Float32Array,
): BeatTimeline {
  const count = values.length / ROW_WIDTH
  if (
    !Number.isInteger(first) ||
    first < 0 ||
    !Number.isInteger(count) ||
    !count ||
    first + count > timeline.sustain.length ||
    !values.every(Number.isFinite)
  )
    throw new Error('节奏数据无效')
  const ranges = timeline.completedRanges ?? []
  for (let i = 0; i < count; i++) {
    const tick = first + i
    if (
      ranges.some(
        (range) =>
          tick >= Math.floor(range.startSeconds * TIMELINE_HZ + 1e-7) &&
          tick <= Math.ceil(range.endSeconds * TIMELINE_HZ - 1e-7),
      )
    )
      continue
    for (let d = 0; d < 4; d++) timeline.levels[d]![tick] = values[ROW_WIDTH * i + d]!
    timeline.sustain[tick] = values[ROW_WIDTH * i + 4]!
  }
  const completedRanges = normalizeBeatRanges(
    [
      ...ranges,
      {
        startSeconds: first / TIMELINE_HZ,
        endSeconds: Math.min(timeline.durationSeconds, (first + count - 1) / TIMELINE_HZ),
      },
    ],
    timeline.durationSeconds,
  )
  return {
    ...timeline,
    completedRanges,
    builtUntilSeconds: completedRanges[0]?.startSeconds === 0 ? completedRanges[0].endSeconds : 0,
  }
}

export function streamCheckpoint(
  timeline: BeatTimeline,
  mode: BeatAnalysisMode,
  rate: number,
  workMs: number,
  mixSilence?: MixSilence,
  channels = 2,
): BeatAnalysisCheckpoint {
  const completedWindows: number[] = []
  for (const range of timeline.completedRanges ?? []) {
    for (let i = Math.ceil(range.startSeconds / 10); i * 10 < range.endSeconds; i++) {
      if (Math.min((i + 1) * 10, timeline.durationSeconds) <= range.endSeconds)
        completedWindows.push(i)
    }
  }
  return {
    version: 1,
    signature: {
      sampleRate: rate,
      sampleCount: Math.round(timeline.durationSeconds * rate),
      channels,
      modelId: mode,
    },
    timeline,
    completedWindows,
    estimatedWorkMs: workMs,
    mixSilence,
  }
}
