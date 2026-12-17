import { LIORA_RATE, LIORA_DELAY_FRAMES, type LioraAssets } from '../../core/analysis/liora'
import { UnsupportedAudio } from '../../core/audio/packet-bytes'
import { combineMixEdges } from '../../core/analysis/stream-edges'
import {
  appendStreamRows,
  planStreamRange,
  streamCheckpoint,
  TIMELINE_HZ,
  type StreamAnalysisJob,
  type StreamResponse,
} from '../../core/analysis/stream-analysis'
import {
  createBeatTimelineBuffer,
  beatRangesDuration,
  type BeatTimeline,
  type BeatTimeRange,
} from '../../core/analysis/beat-timeline'
import type { BeatPreanalysisDependencies } from './beat-preanalysis'
import type { AudioStream } from './audio-stream'
import type { BeatAudioData } from './beat-audio-cache'

export function prepareWorkerStream(
  worker: Worker,
  deps: BeatPreanalysisDependencies,
  source: AudioStream | BeatAudioData,
  assets: LioraAssets | undefined,
  started: number,
  active: () => boolean,
  progress: (fraction: number, range?: BeatTimeRange) => void,
  complete: (timeline: BeatTimeline, keep: boolean) => void,
  fail: (error: unknown) => void,
) {
  const mode = deps.modelId ?? 'basic'
  const stream = 'read' in source ? source : null
  const pcm = 'channels' in source ? source : undefined
  const rate = pcm?.sampleRate ?? (mode === 'liora' ? LIORA_RATE : 48000)
  const duration =
    deps.checkpoint?.timeline.durationSeconds ??
    (pcm ? pcm.channels[0]!.length / rate : Math.round(deps.durationSeconds! * rate) / rate)
  const state = deps.getPlaybackState?.()
  const time = state?.timeSeconds ?? deps.getPrioritySeconds?.() ?? 0
  const range = planStreamRange(
    duration,
    time,
    deps.getBufferSeconds?.() ?? duration,
    deps.checkpoint?.timeline,
  )
  const request: StreamAnalysisJob = {
    type: 'stream',
    ...range,
    mode,
    duration,
    assets,
    pcm,
    id: stream?.index.id ?? -1,
    anchors: stream?.index.anchors ?? [],
    seekableBytes: stream?.seekableBytes,
    preview:
      mode === 'liora' && state?.playing !== false && range.firstTick / TIMELINE_HZ <= time + 1,
    mix: !!deps.onMixSilence,
  }
  let timeline = deps.checkpoint?.timeline ?? createBeatTimelineBuffer(duration)
  // Liora 需要先读入一段伴奏。派发时就公布目标区间，完成度仍只取正式结果。
  const targetSeconds = Math.min(duration, range.targetTick / TIMELINE_HZ)
  const verifiedFraction = () => beatRangesDuration(timeline.completedRanges ?? []) / duration
  if (range.targetTick > range.firstTick)
    progress(verifiedFraction(), {
      startSeconds: range.firstTick / TIMELINE_HZ,
      endSeconds: targetSeconds,
    })
  let preview: BeatTimeline | undefined
  let firstOutputMs: number | undefined
  let mix = deps.checkpoint?.mixSilence
  let estimated = deps.checkpoint?.estimatedWorkMs ?? 0
  let ending = false
  let reading = false
  function publishCheckpoint(): void {
    const checkpoint = streamCheckpoint(timeline, mode, rate, estimated, mix, pcm?.channels.length)
    deps.onCheckpoint?.(checkpoint)
  }
  function pause(): void {
    if (ending || !active()) return
    ending = true
    // A suspended body read must release its connection immediately. No read
    // result is allowed into a worker that has moved on to another song.
    if (reading) {
      stream?.close()
      complete(timeline, false)
    } else worker.postMessage({ type: 'yield' })
  }
  function read(offset: number): void {
    if (!stream || reading) throw new Error('音频读取顺序无效')
    if (ending) {
      complete(timeline, false)
      return
    }
    reading = true
    void stream
      .read(offset)
      .then((data) => {
        reading = false
        if (active()) worker.postMessage({ type: 'bytes', data }, [data.buffer])
      })
      .catch((error: unknown) => {
        if (active()) fail(error)
      })
  }
  function receive(message: Exclude<StreamResponse, { type: 'error' }>): void {
    if (!active()) return
    if (message.type === 'read') {
      read(message.offset)
      return
    }
    if (message.type === 'unsupported') {
      // Never re-decode a whole song after emitting verified partial output.
      if (stream && firstOutputMs === undefined) fail(new UnsupportedAudio())
      else fail(new Error('音频片段不完整，已保留可用的高亮'))
      return
    }
    if (message.type === 'patch') {
      if (message.preview) {
        preview = appendStreamRows(
          preview ?? createBeatTimelineBuffer(duration),
          message.first,
          message.values,
        )
        deps.onPreview?.(preview)
      } else {
        firstOutputMs ??= performance.now() - started
        timeline = appendStreamRows(timeline, message.first, message.values)
        publishCheckpoint()
        deps.onPartial?.(timeline)
        const end = (message.first + message.values.length / 5 - 1) / TIMELINE_HZ
        progress(
          verifiedFraction(),
          end < targetSeconds ? { startSeconds: end, endSeconds: targetSeconds } : undefined,
        )
      }
      return
    }
    if (stream && message.anchors.length > stream.index.anchors.length)
      stream.index.anchors = message.anchors
    mix = combineMixEdges(mix, message.mix)
    if (mix) deps.onMixSilence?.(mix)
    const metrics = message.metrics
    const elapsed = performance.now() - started
    if (metrics.processedSeconds && metrics.processedSeconds > 1)
      estimated = Math.max(
        0,
        ((elapsed - metrics.initializationMs) * 10) / metrics.processedSeconds,
      )
    publishCheckpoint()
    deps.onMetrics?.({
      ...metrics,
      totalMs: elapsed,
      firstOutputMs,
      fetchMs: stream?.fetchMs,
      encodedBytes: stream?.networkBytes,
      decodeMs: Math.max(
        0,
        metrics.totalMs - metrics.inferenceMs - metrics.initializationMs - (stream?.fetchMs ?? 0),
      ),
    })
    complete(timeline, !!metrics.backend)
  }
  // A stable seek triggers a fresh range plan. Normal playback advancing while
  // the model is looking ahead must not repeatedly restart the decoder.
  const maxJump = mode === 'liora' ? LIORA_DELAY_FRAMES / LIORA_RATE + 2 : 6
  let previous = time
  function prioritize(next: number, seeking: boolean): void {
    if (seeking || Math.abs(next - previous) > maxJump) pause()
    previous = next
  }
  return {
    request,
    receive,
    prioritize,
    pause,
    get ending() {
      return ending
    },
    finishYield() {
      complete(timeline, false)
    },
  }
}
