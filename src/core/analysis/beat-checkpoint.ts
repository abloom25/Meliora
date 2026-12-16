import { continuousBeatCoverage } from './beat-scheduling'
import type { MixSilence } from '../audio/smart-mix'
import { snapshotBeatTimeline, type BeatTimeline, type BeatTimeRange } from './beat-timeline'

export interface BeatCheckpointSignature {
  sampleRate: number
  sampleCount: number
  channels: number
  modelId: 'basic' | 'liora'
}

export interface BeatAnalysisCheckpoint {
  mixSilence?: MixSilence
  version: 1
  signature: BeatCheckpointSignature
  timeline: BeatTimeline
  completedWindows: number[]
  estimatedWorkMs: number
}

export interface BeatCheckpointAudio {
  channels: Float32Array[]
  sampleRate: number
  identity?: string
}

export function createBeatCheckpoint(
  signature: BeatCheckpointSignature,
  timeline: BeatTimeline,
  completed: ReadonlySet<number>,
  estimatedWorkMs: number,
): BeatAnalysisCheckpoint {
  return {
    version: 1,
    signature: { ...signature },
    timeline: snapshotBeatTimeline(timeline),
    completedWindows: [...completed].sort((left, right) => left - right),
    estimatedWorkMs,
  }
}

export function beatCheckpointBuffers(checkpoint: BeatAnalysisCheckpoint): ArrayBuffer[] {
  return [
    ...new Set(
      [...checkpoint.timeline.levels, checkpoint.timeline.sustain].map(
        (values) => values.buffer as ArrayBuffer,
      ),
    ),
  ]
}

export function validateBeatCheckpoint(
  checkpoint: BeatAnalysisCheckpoint,
  signature: BeatCheckpointSignature,
  windowCount: number,
): void {
  const duration = signature.sampleCount / signature.sampleRate
  const data = checkpoint.timeline
  const expectedFrames = Math.ceil(duration / (1 / 60)) + 1
  const validValues = (values: Float32Array, length: number): boolean => {
    if (!(values instanceof Float32Array) || values.length !== length) return false
    for (let i = 0; i < length; i++) if (!Number.isFinite(values[i])) return false
    return true
  }
  if (
    checkpoint.version !== 1 ||
    (Object.keys(signature) as Array<keyof BeatCheckpointSignature>).some(
      (key) => checkpoint.signature[key] !== signature[key],
    ) ||
    data.durationSeconds !== duration ||
    data.stepSeconds !== 1 / 60 ||
    data.levels.length !== 4 ||
    !data.levels.every((values) => validValues(values, expectedFrames)) ||
    !validValues(data.sustain, expectedFrames) ||
    !Number.isFinite(checkpoint.estimatedWorkMs) ||
    checkpoint.estimatedWorkMs < 0 ||
    new Set(checkpoint.completedWindows).size !== checkpoint.completedWindows.length ||
    checkpoint.completedWindows.some(
      (index) => !Number.isInteger(index) || index < 0 || index >= windowCount,
    ) ||
    data.completedRanges?.some(
      (range) =>
        !Number.isFinite(range.startSeconds) ||
        !Number.isFinite(range.endSeconds) ||
        range.startSeconds < 0 ||
        range.endSeconds > duration ||
        range.endSeconds <= range.startSeconds,
    )
  )
    throw new Error('节拍续建缓存与音频不匹配，请重新构建')
}

/** Restrict the adaptive scheduler to the requested playback buffer and its seams. */
export function nextBufferedBeatWindow(
  ranges: readonly BeatTimeRange[],
  completed: ReadonlySet<number>,
  timeline: BeatTimeline,
  timeSeconds: number,
  bufferSeconds: number | undefined,
  preferred: number | null,
  seamSeconds = 0,
): number | null {
  if (bufferSeconds === undefined) return preferred
  if (!Number.isFinite(bufferSeconds) || bufferSeconds < 0) throw new Error('节拍缓冲时长无效')
  const start = Math.max(0, Math.min(timeline.durationSeconds, timeSeconds))
  const end = Math.min(timeline.durationSeconds, start + bufferSeconds)
  if (
    end <= start ||
    continuousBeatCoverage(timeline.completedRanges ?? [], start, timeline.durationSeconds) +
      1e-8 >=
      end - start
  )
    return null
  const needed = ranges.flatMap((range, index) =>
    !completed.has(index) &&
    range.startSeconds - seamSeconds < end &&
    range.endSeconds + seamSeconds > start
      ? [index]
      : [],
  )
  if (!needed.length) throw new Error('节拍续建缓存缺少接缝，请重新构建')
  if (preferred !== null && needed.includes(preferred)) return preferred
  // If a slow device predicts beyond this bounded target, prepare its farthest
  // relevant tile instead of silently scanning unrelated later music.
  if (preferred !== null && preferred > needed.at(-1)!) return needed.at(-1)!
  return needed[0]!
}
