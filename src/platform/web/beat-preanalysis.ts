import { probeAudio } from './audio-probe'
import { canStreamAudio, createAudioStream, type AudioStream } from './audio-stream'
import { prepareWorkerStream } from './stream-analysis'
import { STREAM_DURATION_LIMIT, type StreamResponse } from '../../core/analysis/stream-analysis'
import { UnsupportedAudio } from '../../core/audio/packet-bytes'
import {
  beatRangesDuration,
  normalizeBeatRanges,
  createBeatTimelineBuffer,
  type BeatBuildStatus,
  type BeatTimeline,
  type BeatTimeRange,
} from '../../core/analysis/beat-timeline'
import type {
  BeatAnalysisMetrics,
  BeatPreanalysisResponse,
} from '../../core/analysis/beat-preanalysis-protocol'
import { LIORA_RATE, LIORA_VERSION, type LioraAssets } from '../../core/analysis/liora'
import { continuousBeatCoverage, type BeatPlaybackState } from '../../core/analysis/beat-scheduling'
import {
  createBeatCheckpoint,
  validateBeatCheckpoint,
  type BeatAnalysisCheckpoint,
} from '../../core/analysis/beat-checkpoint'
import { abortError, cancellable } from './abortable-task'
import {
  decodeAudioSource,
  readAudio,
  FETCH_TIMEOUT_MS,
  MAX_AUDIO_BYTES,
  type AudioDecoder,
  type AudioReadOptions,
} from './audio-source'
import { readLioraModel } from './useLioraModel'
import {
  pcmBytes,
  sharedAudioCache,
  type BeatAudioCache,
  type BeatAudioData,
} from './beat-audio-cache'
import { acquireBeatModelSession, type BeatWorkerLease } from './beat-worker-pool'
import { beatResultCache, BEAT_RESULT_VERSION, type BeatResultStore } from './beat-result-cache'
import { validPersistentCheckpoint } from '../../core/analysis/beat-result-cache'
import { measureMixSilence, type MixSilence } from '../../core/audio/smart-mix'

const ANALYSIS_TIMEOUT_MS = 120_000
const MODEL_ANALYSIS_TIMEOUT_MS = 600_000
// 单次分段读取已有 12 秒超时。给解码和首轮推理留出余量，避免静默等待整曲的时间上限。
const MODEL_IDLE_MS = 20_000
class ModelWorkerStalled extends Error {}
const MAX_DURATION_SECONDS = 10 * 60
const MAX_PCM_SAMPLES = 64 * 1024 * 1024
const COPY_CHUNK_SAMPLES = 262144
let audioSequence = 0
const audioNamespace = Math.random().toString(36).slice(2)
const persistenceContexts = new Map<
  string,
  { key: string; trackKey: string; generation: number; store: BeatResultStore }
>()

/** Saves an already computed short song when its second listen qualifies after analysis finished. */
export function persistKnownBeatCheckpoint(
  source: string,
  trackKey: string,
  checkpoint: BeatAnalysisCheckpoint,
): void {
  const context = persistenceContexts.get(JSON.stringify([source, checkpoint.signature.modelId]))
  if (context?.trackKey === trackKey && context.generation === context.store.generation)
    void context.store.set(context.key, trackKey, checkpoint, context.generation).catch(() => {})
}

export type BeatTimelineBuilder = (
  source: string,
  signal: AbortSignal,
  onStatus: (status: BeatBuildStatus) => void,
  dependencies?: BeatPreanalysisDependencies,
) => Promise<BeatTimeline>

export interface BeatPreanalysisDependencies extends AudioReadOptions {
  onMixSilence?: (cues: MixSilence) => void
  persistent?: { trackKey: string; eligible: () => boolean }
  resultCache?: BeatResultStore
  /** Read from the active media element before requesting a full-file decode. */
  durationSeconds?: number
  modelId?: 'liora'
  onMetrics?: (metrics: BeatAnalysisMetrics) => void
  /** Test/custom worker factories remain isolated unless explicitly opted in. */
  reuseModelSession?: boolean
  onPartial?: (timeline: BeatTimeline) => void
  /** Temporary basic output; must not enter model coverage, cache, or checkpoints. */
  onPreview?: (timeline: BeatTimeline) => void
  checkpoint?: BeatAnalysisCheckpoint
  onCheckpoint?: (checkpoint: BeatAnalysisCheckpoint) => void
  getBufferSeconds?: () => number
  maxWindows?: number
  subscribeYield?: (listener: () => void) => () => void
  audioCache?: BeatAudioCache
  /** Read just before dispatch, so loading the model/audio does not freeze the priority. */
  getPrioritySeconds?: () => number
  getPlaybackState?: () => BeatPlaybackState
  /** Retarget pending windows without reloading audio, the model, or completed results. */
  subscribePriority?: (listener: (playback: BeatPlaybackState) => void) => () => void
  readModel?: (signal: AbortSignal) => Promise<LioraAssets>
  decode?: AudioDecoder
  createWorker?: () => Worker
  decodeTimeoutMs?: number
  analysisTimeoutMs?: number
}

async function fingerprint(encoded: ArrayBuffer): Promise<string | null> {
  try {
    const digest = await globalThis.crypto?.subtle?.digest('SHA-256', encoded)
    return digest
      ? `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
      : null
  } catch {
    return null
  }
}

async function copyChannels(
  audio: AudioBuffer,
  signal: AbortSignal,
): Promise<Float32Array<ArrayBuffer>[]> {
  if (
    !Number.isFinite(audio.duration) ||
    audio.duration <= 0 ||
    audio.duration > MAX_DURATION_SECONDS ||
    !Number.isFinite(audio.sampleRate) ||
    audio.sampleRate < 8000 ||
    audio.sampleRate > 192000 ||
    audio.numberOfChannels < 1 ||
    audio.numberOfChannels > 8 ||
    audio.length * audio.numberOfChannels > MAX_PCM_SAMPLES
  ) {
    throw new Error('这首歌曲过长或音频格式不适合预分析，播放不受影响')
  }
  // This OfflineAudioContext buffer is never played. Move its channel storage into
  // our exclusive ownership instead of allocating a second full-song PCM copy.
  // Some engines disallow detaching native buffers; keep the chunked fallback.
  if (typeof audio.getChannelData === 'function' && typeof structuredClone === 'function') {
    try {
      const views = Array.from({ length: audio.numberOfChannels }, (_, index) =>
        audio.getChannelData(index),
      )
      const buffers = [...new Set(views.map((view) => view.buffer))]
      if (
        views.every((view) => view.length === audio.length) &&
        buffers.every((buffer) => buffer instanceof ArrayBuffer)
      ) {
        signal.throwIfAborted()
        return structuredClone(views, { transfer: buffers }) as Float32Array<ArrayBuffer>[]
      }
    } catch (error) {
      if (signal.aborted) throw error
    }
  }
  const channels: Float32Array<ArrayBuffer>[] = []
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const samples = new Float32Array(audio.length)
    for (let offset = 0; offset < samples.length; offset += COPY_CHUNK_SAMPLES) {
      signal.throwIfAborted()
      audio.copyFromChannel(samples.subarray(offset, offset + COPY_CHUNK_SAMPLES), channel, offset)
      // Avoid a multi-megabyte synchronous PCM copy blocking playback controls.
      if (offset + COPY_CHUNK_SAMPLES < samples.length)
        await new Promise<void>((resolve, reject) => {
          const abort = (): void => {
            window.clearTimeout(timer)
            reject(abortError())
          }
          const timer = window.setTimeout(() => {
            signal.removeEventListener('abort', abort)
            resolve()
          }, 0)
          signal.addEventListener('abort', abort, { once: true })
        })
    }
    channels.push(samples)
  }
  signal.throwIfAborted()
  return channels
}

function analyse(
  source: BeatAudioData | AudioStream,
  signal: AbortSignal,
  onProgress: (progress: number, activeRange?: BeatTimeRange) => void,
  dependencies: BeatPreanalysisDependencies,
  model?: LioraAssets,
  onAudioReturned?: (audio: BeatAudioData) => void,
  lease?: BeatWorkerLease,
  started = performance.now(),
  audioIdentity?: string,
): Promise<BeatTimeline> {
  return new Promise<BeatTimeline>((resolve, reject) => {
    const channels = 'channels' in source ? source.channels : []
    const sampleRate = 'sampleRate' in source ? source.sampleRate : 48000
    // postMessage detaches the channel buffers. Their lengths will be zero
    // by the time a native worker returns its final checkpoint.
    const sampleCount = channels[0]?.length ?? 0
    const streaming = 'read' in source || !!dependencies.modelId
    let streamJob: ReturnType<typeof prepareWorkerStream> | undefined
    signal.throwIfAborted()
    if (!dependencies.createWorker && typeof Worker === 'undefined') {
      reject(new Error('此浏览器无法在后台构建高亮，播放不受影响'))
      return
    }
    const worker =
      lease?.worker ??
      (dependencies.createWorker
        ? dependencies.createWorker()
        : streaming
          ? new Worker(new URL('../../workers/stream-analysis.worker.ts', import.meta.url), {
              type: 'module',
            })
          : new Worker(new URL('../../workers/beat-preanalysis.worker.ts', import.meta.url), {
              type: 'module',
            }))
    lease?.attach(worker)
    let settled = false
    let idleTimer: number | undefined
    let unsubscribePriority: (() => void) | undefined
    let unsubscribeYield: (() => void) | undefined
    const finish = (action: () => void, keepSession = false): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      window.clearTimeout(idleTimer)
      signal.removeEventListener('abort', abort)
      unsubscribePriority?.()
      unsubscribeYield?.()
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      if (lease) lease.release(keepSession)
      else worker.terminate()
      action()
    }
    const abort = (): void => finish(() => reject(abortError()))
    const timer = window.setTimeout(
      () => finish(() => reject(new Error('高亮构建超时，可稍后重试'))),
      dependencies.analysisTimeoutMs ??
        (dependencies.modelId ? MODEL_ANALYSIS_TIMEOUT_MS : ANALYSIS_TIMEOUT_MS),
    )
    function observeWorker(): void {
      if (settled || streamJob?.ending || !dependencies.modelId) return
      window.clearTimeout(idleTimer)
      idleTimer = window.setTimeout(() => {
        finish(() =>
          reject(new ModelWorkerStalled('Liora 长时间没有返回结果，请重试或切换到基础模式')),
        )
      }, MODEL_IDLE_MS)
    }
    // 让出任务时 Worker 可能仍阻塞在推理中。给它一次交回断点的机会，
    // 超时只保留已经收到的区间，不重启已被拖动、暂停或切歌取代的任务。
    function waitForYield(): void {
      if (settled || !streamJob?.ending) return
      window.clearTimeout(idleTimer)
      idleTimer = window.setTimeout(() => streamJob?.finishYield(), 1500)
    }
    signal.addEventListener('abort', abort, { once: true })
    const receive = (message: BeatPreanalysisResponse | StreamResponse): void => {
      if (settled) return
      if (
        message.type === 'patch' ||
        message.type === 'read' ||
        message.type === 'preview' ||
        message.type === 'progress' ||
        message.type === 'partial'
      )
        observeWorker()
      if (
        message.type === 'read' ||
        message.type === 'patch' ||
        message.type === 'done' ||
        message.type === 'unsupported'
      ) {
        if (!streamJob) throw new Error('音频处理任务不匹配')
        if (message.type === 'done' && message.pcm)
          onAudioReturned?.({ ...message.pcm, identity: audioIdentity } as BeatAudioData)
        streamJob.receive(message)
      } else if (message.type === 'preview') {
        dependencies.onPreview?.(message.timeline)
      } else if (message.type === 'progress') {
        if (Number.isFinite(message.progress))
          onProgress(Math.max(0, Math.min(1, message.progress)), message.activeRange)
      } else if (message.type === 'partial') {
        if (message.checkpoint) dependencies.onCheckpoint?.(message.checkpoint)
        dependencies.onPartial?.(message.timeline)
        onProgress(Math.max(0, Math.min(1, message.progress)), message.activeRange)
      } else if (message.type === 'buffered') {
        onAudioReturned?.({ ...message.audio, identity: audioIdentity } as BeatAudioData)
        dependencies.onCheckpoint?.(message.checkpoint)
        dependencies.onPartial?.(message.checkpoint.timeline)
        const timeline = message.checkpoint.timeline
        onProgress(
          Math.min(
            1,
            beatRangesDuration(timeline.completedRanges ?? []) / timeline.durationSeconds,
          ),
        )
        dependencies.onMetrics?.({
          initializationMs: 0,
          inferenceMs: 0,
          sessionReused: false,
          ...message.metrics,
          totalMs: performance.now() - started,
        })
        finish(() => resolve(timeline), !!message.metrics?.backend)
      } else if (message.type === 'complete') {
        if (message.audio)
          onAudioReturned?.({ ...message.audio, identity: audioIdentity } as BeatAudioData)
        const signature = {
          sampleRate,
          sampleCount,
          channels: channels.length,
          modelId: dependencies.modelId ?? ('basic' as const),
        }
        const duration = signature.sampleCount / signature.sampleRate
        const count = Math.ceil(duration / 10)
        const checkpoint = createBeatCheckpoint(
          signature,
          message.timeline,
          new Set(Array.from({ length: count }, (_, index) => index)),
          dependencies.checkpoint?.estimatedWorkMs ?? 0,
        )
        dependencies.onCheckpoint?.(checkpoint)
        dependencies.onMetrics?.({
          initializationMs: 0,
          inferenceMs: 0,
          sessionReused: false,
          ...message.metrics,
          totalMs: performance.now() - started,
        })
        finish(() => resolve(message.timeline), !!message.metrics?.backend)
      } else if (message.type === 'error') {
        finish(() =>
          reject(
            new Error(
              /[\u3400-\u9fff]/.test(message.message)
                ? message.message
                : '高亮构建失败，播放不受影响，可重新尝试',
            ),
          ),
        )
      }
    }
    worker.onmessage = (event: MessageEvent<BeatPreanalysisResponse | StreamResponse>): void => {
      try {
        receive(event.data)
      } catch (error) {
        finish(() => reject(error))
      }
    }
    worker.onerror = worker.onmessageerror = (): void => {
      finish(() => reject(new Error('高亮构建失败，播放不受影响，可重新尝试')))
    }
    try {
      const transfer: Transferable[] = [...new Set(channels.map((data) => data.buffer))]
      if (model) transfer.push(model.model, model.wasmBinary)
      if (streaming) {
        streamJob = prepareWorkerStream(
          worker,
          dependencies,
          source,
          model,
          started,
          () => !settled,
          onProgress,
          (timeline, keep) => finish(() => resolve(timeline), keep),
          (error) => finish(() => reject(error)),
        )
      }
      if (settled) return
      observeWorker()
      worker.postMessage(
        streamJob?.request ?? {
          type: 'build',
          channels,
          sampleRate,
          audioIdentity,
          prioritySeconds: dependencies.getPrioritySeconds?.() ?? 0,
          playback: dependencies.getPlaybackState?.(),
          checkpoint: dependencies.checkpoint,
          bufferSeconds: dependencies.getBufferSeconds?.(),
          maxWindows: dependencies.maxWindows,
        },
        transfer,
      )
      unsubscribePriority = dependencies.subscribePriority?.((playback) => {
        if (settled || !Number.isFinite(playback.timeSeconds)) return
        try {
          if (streamJob) {
            if (streamJob.ending) return
            streamJob.prioritize(playback.timeSeconds, playback.seeking)
            waitForYield()
            return
          }
          worker.postMessage({
            type: 'prioritize',
            ...playback,
            timeSeconds: Math.max(0, playback.timeSeconds),
            ...(dependencies.getBufferSeconds
              ? { bufferSeconds: dependencies.getBufferSeconds() }
              : {}),
          })
        } catch (error) {
          finish(() => reject(error))
        }
      })
      if (settled) {
        unsubscribePriority?.()
        return
      }
      unsubscribeYield = dependencies.subscribeYield?.(() => {
        if (settled) return
        try {
          if (streamJob) {
            if (streamJob.ending) return
            streamJob.pause()
            waitForYield()
          } else worker.postMessage({ type: 'yield' })
        } catch (error) {
          finish(() => reject(error))
        }
      })
      if (settled) unsubscribeYield?.()
    } catch (error) {
      finish(() => reject(error))
    }
  })
}

async function decodeChannels(
  encoded: ArrayBuffer,
  signal: AbortSignal,
  dependencies: BeatPreanalysisDependencies,
): Promise<BeatAudioData> {
  let audio: AudioBuffer
  try {
    audio = await decodeAudioSource(encoded, signal, {
      decode: dependencies.decode,
      decodeTimeoutMs: dependencies.decodeTimeoutMs,
      sampleRate: dependencies.modelId ? LIORA_RATE : 48000,
    })
  } catch (error) {
    if (signal.aborted) throw abortError()
    if (error instanceof Error && /浏览器|超时/.test(error.message)) throw error
    throw new Error('这首歌曲无法解码，暂时无法构建高亮', { cause: error })
  }
  signal.throwIfAborted()
  const channels = await copyChannels(audio, signal)
  // The decoder's full multichannel buffer leaves scope before starting the worker job.
  return {
    channels,
    sampleRate: audio.sampleRate,
    identity: `memory:${audioNamespace}:${++audioSequence}`,
  }
}

export async function buildBeatTimeline(
  source: string,
  signal: AbortSignal,
  onStatus: (status: BeatBuildStatus) => void,
  dependencies: BeatPreanalysisDependencies = {},
): Promise<BeatTimeline> {
  let streaming = !dependencies.decode && !dependencies.createWorker && canStreamAudio()
  let recovering = false
  let checkpoint = dependencies.checkpoint
  for (;;) {
    try {
      return await build(
        source,
        signal,
        recovering ? (status) => onStatus({ ...status, recovering: true }) : onStatus,
        {
          ...dependencies,
          checkpoint,
          onCheckpoint(next) {
            checkpoint = next
            dependencies.onCheckpoint?.(next)
          },
        },
        streaming,
      )
    } catch (error) {
      signal.throwIfAborted()
      if (streaming && error instanceof UnsupportedAudio) {
        streaming = false
        continue
      }
      // 旧 Worker 已终止并归还会话。只重建一次，并从当前播放位置和已验证的断点续算。
      if (!(error instanceof ModelWorkerStalled) || recovering) throw error
      recovering = true
      // 首段尚未产出时绕开可能卡住的流式解码器。有断点或长音频仍按分段方式恢复。
      if (!checkpoint && (dependencies.durationSeconds ?? Infinity) <= MAX_DURATION_SECONDS)
        streaming = false
    }
  }
}

async function build(
  source: string,
  signal: AbortSignal,
  onStatus: (status: BeatBuildStatus) => void,
  dependencies: BeatPreanalysisDependencies,
  streaming: boolean,
): Promise<BeatTimeline> {
  const started = performance.now()
  const savedTimeline = dependencies.checkpoint?.timeline
  let completedRanges: BeatTimeRange[] = savedTimeline
    ? normalizeBeatRanges(
        savedTimeline.completedRanges ?? [
          {
            startSeconds: 0,
            endSeconds: savedTimeline.builtUntilSeconds ?? savedTimeline.durationSeconds,
          },
        ],
        savedTimeline.durationSeconds,
      )
    : []
  let availableSeconds = beatRangesDuration(completedRanges)
  let activeRange: BeatTimeRange | undefined
  let durationSeconds = savedTimeline?.durationSeconds ?? dependencies.durationSeconds
  const update = (phase: BeatBuildStatus['phase'], progress = 0): void => {
    if (!signal.aborted)
      onStatus({
        phase,
        progress,
        error: null,
        availableSeconds,
        durationSeconds,
        completedRanges,
        activeRange,
        playbackSeconds: dependencies.getPrioritySeconds?.() ?? 0,
      })
  }
  signal.throwIfAborted()
  const duration = dependencies.durationSeconds
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('暂时无法确定歌曲时长，稍后可重新构建高亮')
  }
  // Reject long tracks before native decoding allocates the full PCM buffer.
  // Metadata can be inaccurate, so validate actual decoded dimensions again below.
  if (
    streaming
      ? duration > STREAM_DURATION_LIMIT
      : duration > MAX_DURATION_SECONDS || duration * 48000 * 2 > MAX_PCM_SAMPLES
  ) {
    throw new Error('这首歌曲过长，已跳过高亮构建，播放不受影响')
  }
  const audioCache = dependencies.audioCache ?? sharedAudioCache
  const resultCache = dependencies.resultCache ?? beatResultCache.store
  const persistenceGeneration = resultCache.generation
  const persistent = dependencies.persistent
  const preparation = new AbortController()
  const abortPreparation = (): void => preparation.abort()
  signal.addEventListener('abort', abortPreparation, { once: true })
  let audio = audioCache.takePcm(source)
  const stream =
    streaming && !audio ? createAudioStream(source, preparation.signal, dependencies) : undefined
  let encoded: ArrayBuffer | undefined
  let identity = audio?.identity
  let persistenceKey: string | null = null
  let lease: BeatWorkerLease | undefined
  let sourcePreparation: Promise<void> | undefined
  let checkpoint = dependencies.checkpoint
  let restoredFromDisk = false
  const preparationMetrics: Pick<
    BeatAnalysisMetrics,
    | 'fetchMs'
    | 'hashMs'
    | 'cacheReadMs'
    | 'decodeMs'
    | 'modelPreparationMs'
    | 'cacheReadyMs'
    | 'cacheOrigin'
    | 'cacheOnly'
    | 'encodedBytes'
    | 'pcmBytes'
  > = {
    fetchMs: 0,
    hashMs: 0,
    cacheReadMs: 0,
    decodeMs: 0,
    modelPreparationMs: 0,
    cacheOrigin: 'none',
    cacheOnly: false,
    encodedBytes: 0,
    pcmBytes: audio ? pcmBytes(audio) : 0,
  }
  const publishPartial = (timeline: BeatTimeline): void => {
    completedRanges = normalizeBeatRanges(
      timeline.completedRanges ?? [
        { startSeconds: 0, endSeconds: timeline.builtUntilSeconds ?? timeline.durationSeconds },
      ],
      timeline.durationSeconds,
    )
    availableSeconds = beatRangesDuration(completedRanges)
    durationSeconds = timeline.durationSeconds
    dependencies.onPartial?.(timeline)
  }
  const canRestore = (): boolean =>
    persistenceGeneration === resultCache.generation && !!persistent?.eligible()
  const registerPersistence = (): void => {
    persistenceKey =
      persistent && identity?.startsWith('sha256:')
        ? JSON.stringify([
            BEAT_RESULT_VERSION,
            persistent.trackKey,
            dependencies.modelId ? LIORA_VERSION : 'basic',
            identity,
          ])
        : null
    if (!persistenceKey || !persistent) return
    const contextKey = JSON.stringify([source, dependencies.modelId ?? 'basic'])
    persistenceContexts.delete(contextKey)
    persistenceContexts.set(contextKey, {
      key: persistenceKey,
      trackKey: persistent.trackKey,
      generation: persistenceGeneration,
      store: resultCache,
    })
    while (persistenceContexts.size > 6)
      persistenceContexts.delete(persistenceContexts.keys().next().value!)
  }
  const hashEncoded = async (bytes: ArrayBuffer): Promise<void> => {
    const hashStarted = performance.now()
    try {
      const hash = await cancellable(
        () => fingerprint(bytes),
        preparation.signal,
        30_000,
        '音频校验超时',
      )
      preparation.signal.throwIfAborted()
      if (hash) identity = hash
    } catch (error) {
      if (preparation.signal.aborted) throw error
      // Without a verifiable digest the normal in-memory build remains available.
    } finally {
      preparationMetrics.hashMs = performance.now() - hashStarted
    }
  }
  const prepareSource = (): Promise<void> => {
    sourcePreparation ??= (async () => {
      preparation.signal.throwIfAborted()
      if (stream) {
        update('fetching')
        if (persistent) {
          identity = (await stream.identity()) ?? undefined
          registerPersistence()
        } else await stream.read(0)
        preparationMetrics.fetchMs = stream.fetchMs
        preparationMetrics.encodedBytes = stream.networkBytes
        preparation.signal.throwIfAborted()
        return
      }
      if (audio) {
        if (persistent && !identity?.startsWith('sha256:')) {
          const cachedEncoded = audioCache.readEncoded(source)
          if (cachedEncoded) {
            preparationMetrics.encodedBytes = cachedEncoded.byteLength
            await hashEncoded(cachedEncoded)
            audio.identity = identity
          }
        }
        registerPersistence()
        return
      }
      encoded = audioCache.readEncoded(source)
      if (encoded && encoded.byteLength > (dependencies.maxAudioBytes ?? MAX_AUDIO_BYTES)) {
        audioCache.delete(source)
        encoded = undefined
      }
      if (!encoded) {
        update('fetching')
        const fetchStarted = performance.now()
        try {
          encoded = await readAudio(
            source,
            preparation.signal,
            (progress) => update('fetching', progress),
            dependencies,
            audioCache,
          )
        } finally {
          preparationMetrics.fetchMs = performance.now() - fetchStarted
        }
        preparation.signal.throwIfAborted()
      }
      preparationMetrics.encodedBytes = encoded.byteLength
      // decodeAudioData may detach its input. Verify the exact complete bytes first.
      if (persistent) await hashEncoded(encoded)
      registerPersistence()
    })()
    return sourcePreparation
  }
  const decodeSource = async (): Promise<void> => {
    await prepareSource()
    preparation.signal.throwIfAborted()
    if (audio) return
    update('decoding')
    const decodeStarted = performance.now()
    try {
      audio = await decodeChannels(encoded!, preparation.signal, dependencies)
      if (identity) audio.identity = identity
      identity = audio.identity
      preparationMetrics.pcmBytes = pcmBytes(audio)
    } catch (error) {
      // Cancelled siblings preserve compressed audio; malformed audio is retried fresh.
      if (!preparation.signal.aborted) audioCache.delete(source)
      throw error
    } finally {
      preparationMetrics.decodeMs = performance.now() - decodeStarted
      encoded = undefined
    }
  }
  const matchesAudio = (saved: BeatAnalysisCheckpoint): boolean => {
    if (!audio) return true
    try {
      const decodedDuration = audio.channels[0]!.length / audio.sampleRate
      validateBeatCheckpoint(
        saved,
        {
          sampleRate: audio.sampleRate,
          sampleCount: audio.channels[0]!.length,
          channels: audio.channels.length,
          modelId: dependencies.modelId ?? 'basic',
        },
        Math.ceil(decodedDuration / 10),
      )
      return true
    } catch {
      return false
    }
  }
  const matchesCache = (saved: BeatAnalysisCheckpoint, checkMetadata = true): boolean =>
    validPersistentCheckpoint(saved) &&
    saved.signature.modelId === (dependencies.modelId ?? 'basic') &&
    // Media metadata and decoder padding can differ slightly. Content hashes are
    // authoritative, while this rejects a stale/malformed duration before decode.
    (!checkMetadata || Math.abs(saved.timeline.durationSeconds - duration) <= 0.25) &&
    matchesAudio(saved)
  const enoughCoverage = (saved: BeatAnalysisCheckpoint): boolean => {
    const target = dependencies.getBufferSeconds?.()
    const savedDuration = saved.timeline.durationSeconds
    const time =
      target === undefined
        ? 0
        : (dependencies.getPlaybackState?.().timeSeconds ??
          dependencies.getPrioritySeconds?.() ??
          0)
    if (
      !Number.isFinite(time) ||
      (target !== undefined && (!Number.isFinite(target) || target < 0))
    )
      return false
    const playhead = Math.max(0, Math.min(savedDuration, time))
    return (
      continuousBeatCoverage(
        saved.timeline.completedRanges ?? [
          { startSeconds: 0, endSeconds: saved.timeline.builtUntilSeconds ?? savedDuration },
        ],
        playhead,
        savedDuration,
      ) +
        0.01 >=
      Math.min(target ?? savedDuration, savedDuration - playhead)
    )
  }
  const publishCached = (saved: BeatAnalysisCheckpoint, origin: 'memory' | 'persistent'): void => {
    preparation.signal.throwIfAborted()
    preparationMetrics.cacheOrigin = origin
    preparationMetrics.cacheReadyMs = performance.now() - started
    dependencies.onCheckpoint?.(saved)
    preparation.signal.throwIfAborted()
    if (origin === 'persistent' && !canRestore()) return
    publishPartial(saved.timeline)
    preparation.signal.throwIfAborted()
    update(
      enoughCoverage(saved) ? 'buffered' : 'analysing',
      availableSeconds / saved.timeline.durationSeconds,
    )
  }
  const returnCached = async (saved: BeatAnalysisCheckpoint): Promise<BeatTimeline> => {
    // Older checkpoints have beats but no trim points. Reuse their beats and only
    // read PCM if smart mixing actually needs the missing cues.
    if (dependencies.onMixSilence && !saved.mixSilence?.edgePower) {
      try {
        if (stream) {
          const result = await probeAudio(
            source,
            duration,
            preparation.signal,
            'edges',
            dependencies,
          )
          if (result?.mix) saved.mixSilence = result.mix
        } else {
          await decodeSource()
          preparation.signal.throwIfAborted()
          saved.mixSilence = measureMixSilence(audio!.channels, audio!.sampleRate)
        }
        if (persistent && persistenceKey && canRestore())
          void resultCache
            .set(persistenceKey, persistent.trackKey, saved, persistenceGeneration)
            .catch(() => {})
      } catch {
        preparation.signal.throwIfAborted()
      }
    }
    if (saved.mixSilence) dependencies.onMixSilence?.(saved.mixSilence)
    preparation.signal.throwIfAborted()
    dependencies.onMetrics?.({
      initializationMs: 0,
      inferenceMs: 0,
      sessionReused: false,
      ...preparationMetrics,
      cacheOnly: true,
      totalMs: performance.now() - started,
    })
    preparation.signal.throwIfAborted()
    return saved.timeline
  }
  try {
    // In-memory checkpoints are already scoped to this source/model by the caller.
    // Validate before taking this fast path, and never acquire an inference lease.
    if (checkpoint && matchesCache(checkpoint, false)) {
      registerPersistence()
      publishCached(checkpoint, 'memory')
      if (enoughCoverage(checkpoint)) return await returnCached(checkpoint)
    } else checkpoint = undefined

    if (!checkpoint && persistent && canRestore()) {
      await prepareSource()
      preparation.signal.throwIfAborted()
      if (persistenceKey && canRestore()) {
        const readStarted = performance.now()
        let restored: BeatAnalysisCheckpoint | null = null
        try {
          restored = await cancellable(
            () => resultCache.get(persistenceKey!),
            preparation.signal,
            2000,
            '节拍缓存读取超时',
          )
        } catch (error) {
          if (preparation.signal.aborted) throw error
        } finally {
          preparationMetrics.cacheReadMs = performance.now() - readStarted
        }
        preparation.signal.throwIfAborted()
        if (restored && canRestore() && matchesCache(restored)) {
          checkpoint = restored
          restoredFromDisk = true
          publishCached(restored, 'persistent')
          if (canRestore() && enoughCoverage(restored)) return await returnCached(restored)
        }
      }
    }
    preparation.signal.throwIfAborted()
    let modelReady = !dependencies.modelId
    const prepareModel = async (): Promise<LioraAssets | undefined> => {
      preparation.signal.throwIfAborted()
      if (!dependencies.modelId) return undefined
      const modelStarted = performance.now()
      try {
        update('loading-model')
        if (
          dependencies.reuseModelSession ??
          (!dependencies.createWorker && !dependencies.readModel)
        ) {
          lease = await acquireBeatModelSession(preparation.signal)
          lease.signal.addEventListener('abort', abortPreparation, { once: true })
          if (lease.signal.aborted) preparation.abort()
          preparation.signal.throwIfAborted()
          if (lease.ready) {
            modelReady = true
            return undefined
          }
        }
        const readModel = dependencies.readModel ?? readLioraModel
        const model = await cancellable<LioraAssets>(
          () => readModel(preparation.signal),
          preparation.signal,
          FETCH_TIMEOUT_MS,
          '模型读取超时，请重新尝试',
        )
        modelReady = true
        return model
      } finally {
        preparationMetrics.modelPreparationMs = performance.now() - modelStarted
      }
    }
    // Ordinary builds still overlap model preparation and audio fetch/decode.
    // A cache candidate is resolved first so it never waits on unavailable assets.
    const [model] = await Promise.all([
      prepareModel(),
      (stream ? prepareSource() : decodeSource()).then(() => {
        if (!modelReady && !preparation.signal.aborted) update('loading-model')
      }),
    ]).catch((error: unknown) => {
      preparation.abort()
      throw error
    })
    preparation.signal.throwIfAborted()
    const sampleRate = audio?.sampleRate ?? (dependencies.modelId ? LIORA_RATE : 48000)
    durationSeconds = audio ? audio.channels[0]!.length / sampleRate : duration
    if (checkpoint && (!matchesAudio(checkpoint) || (restoredFromDisk && !canRestore()))) {
      checkpoint = undefined
      preparationMetrics.cacheOrigin = 'none'
      delete preparationMetrics.cacheReadyMs
      // Replace a previously published partial cache if the decoder or generation
      // invalidates it; stale coverage must not become the next resume checkpoint.
      const empty = createBeatCheckpoint(
        {
          sampleRate,
          sampleCount: audio ? audio.channels[0]!.length : Math.round(duration * sampleRate),
          channels: audio?.channels.length ?? 2,
          modelId: dependencies.modelId ?? 'basic',
        },
        createBeatTimelineBuffer(durationSeconds),
        new Set(),
        0,
      )
      dependencies.onCheckpoint?.(empty)
      publishPartial(empty.timeline)
    }
    update('analysing')
    const mixSilence =
      checkpoint?.mixSilence?.edgePower || !audio || !dependencies.onMixSilence
        ? checkpoint?.mixSilence
        : measureMixSilence(audio.channels, sampleRate)
    if (mixSilence) dependencies.onMixSilence?.(mixSilence)
    let latest: BeatAnalysisCheckpoint | undefined
    // Native decoding is indivisible. If the result cannot fit in the cache,
    // finish the active track in one pass while still publishing each window.
    // An idle neighbour only needs its intro. Playback can still preempt either.
    const singlePass = !!audio && (preparationMetrics.pcmBytes ?? 0) > audioCache.pcmCapacityBytes
    const decodedSeconds = durationSeconds
    const result = await analyse(
      stream ?? audio!,
      preparation.signal,
      (progress, nextRange) => {
        activeRange = nextRange
        update('analysing', progress)
      },
      {
        ...dependencies,
        ...(singlePass
          ? {
              maxWindows: Math.ceil(decodedSeconds / 10),
              getBufferSeconds: () =>
                dependencies.getPlaybackState?.().playing === false
                  ? (dependencies.getBufferSeconds?.() ?? decodedSeconds)
                  : decodedSeconds,
            }
          : {}),
        checkpoint,
        onMetrics: (metrics) =>
          dependencies.onMetrics?.(
            stream ? { ...preparationMetrics, ...metrics } : { ...metrics, ...preparationMetrics },
          ),
        onCheckpoint: (next) => {
          if (!next.mixSilence) next.mixSilence = mixSilence
          latest = next
          dependencies.onCheckpoint?.(next)
        },
        onPartial: publishPartial,
      },
      model,
      (returned) => audioCache.putPcm(source, returned),
      lease,
      started,
      audio?.identity,
    )
    if (latest && persistenceKey && persistent && canRestore() && !signal.aborted)
      void resultCache
        .set(persistenceKey, persistent.trackKey, latest, persistenceGeneration)
        .catch(() => {})
    return result
  } finally {
    stream?.close()
    signal.removeEventListener('abort', abortPreparation)
    lease?.signal.removeEventListener('abort', abortPreparation)
    lease?.release(false)
    preparation.abort()
    if (audio) audioCache.putPcm(source, audio)
  }
}
