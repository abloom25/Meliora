import { type AudioReadOptions, AudioNetworkError } from './audio-stream'
import { probeAudio } from './audio-probe'
import { MAX_ALBUM_SAMPLES } from '../../core/audio/audio-probe'
import { httpFetch, type HttpFetcher } from '../../services/http'
import { sharedAudioCache, type BeatAudioCache, type BeatAudioData } from './beat-audio-cache'
import { abortError, cancellable } from './abortable-task'

export const FETCH_TIMEOUT_MS = 120_000
const DECODE_TIMEOUT_MS = 45_000
export const MAX_AUDIO_BYTES = 64 * 1024 * 1024
export type AudioDecoder = (encoded: ArrayBuffer) => Promise<AudioBuffer>
export { AudioNetworkError, type AudioReadOptions } from './audio-stream'

const nativeDecodeLane = {}
const decoderQueues = new WeakMap<object, Promise<void>>()
async function downloadAudio(
  source: string,
  signal: AbortSignal,
  onProgress: (progress: number, bytes: number) => void,
  dependencies: AudioReadOptions,
): Promise<ArrayBuffer> {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  const maximum = dependencies.maxAudioBytes ?? MAX_AUDIO_BYTES
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, dependencies.fetchTimeoutMs ?? FETCH_TIMEOUT_MS)
  try {
    controller.signal.throwIfAborted()
    const response = await (dependencies.fetcher ?? httpFetch)(source, {
      signal: controller.signal,
      cache: 'default',
      // CORS-safelisted header also tells our SW to leave large audio bodies alone.
      headers: { Accept: 'audio/*' },
    })
    if ([408, 500, 502, 503, 504].includes(response.status))
      throw new AudioNetworkError('无法完整读取这首歌曲，暂时无法构建高亮')
    if (!response.ok || response.status === 206)
      throw new Error('无法完整读取这首歌曲，暂时无法构建高亮')
    const contentType = response.headers.get('content-type') ?? ''
    if (/text\/html|application\/(?:json|vnd\.apple\.mpegurl)|mpegurl/i.test(contentType))
      throw new Error('这个音源不提供完整音频文件，暂时无法构建高亮')
    const declaredSize = Number(response.headers.get('content-length'))
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0)
      throw new AudioNetworkError('音频长度无效')
    if (declaredSize > maximum) throw new Error('这首歌曲文件较大，已跳过高亮构建')
    onProgress(0, declaredSize || 0)
    controller.signal.throwIfAborted()
    if (!response.body) {
      const data = await response.arrayBuffer()
      controller.signal.throwIfAborted()
      if (!data.byteLength || data.byteLength > maximum)
        throw new Error('这首歌曲文件大小不适合构建高亮')
      onProgress(1, data.byteLength)
      return data
    }
    const reader = response.body.getReader()
    // A declared body goes directly into its decoder allocation. Do not retain
    // every network chunk and then concatenate another full track.
    let encoded = new Uint8Array(declaredSize || Math.min(maximum, 64 * 1024))
    let received = 0
    try {
      for (;;) {
        controller.signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        const end = received + value.byteLength
        if (end > maximum) throw new Error('这首歌曲文件较大，已跳过高亮构建')
        if (end > encoded.length) {
          const next = new Uint8Array(Math.min(maximum, Math.max(end, encoded.length * 2)))
          next.set(encoded)
          encoded = next
        }
        encoded.set(value, received)
        received = end
        onProgress(
          declaredSize > 0 ? Math.min(1, received / declaredSize) : 0,
          Math.max(received, declaredSize || 0),
        )
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    controller.signal.throwIfAborted()
    if (!received) throw new Error('音频文件为空，暂时无法构建高亮')
    onProgress(1, received)
    return encoded.length === received ? encoded.buffer : encoded.buffer.slice(0, received)
  } catch (error) {
    if (signal.aborted) throw abortError()
    if (timedOut) throw new AudioNetworkError('读取音频超时，可稍后重新构建高亮', { cause: error })
    if (error instanceof TypeError)
      throw new AudioNetworkError('当前音源不允许读取音频或网络中断，播放不受影响', {
        cause: error,
      })
    throw error
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    controller.abort()
  }
}

interface DownloadSubscriber {
  progress: (fraction: number, bytes: number) => void
  resolve: (bytes: ArrayBuffer) => void
  reject: (error: unknown) => void
}

interface PendingDownload {
  source: string
  cache: BeatAudioCache
  fetcher: HttpFetcher
  timeout: number
  capacity: number
  controller: AbortController
  subscribers: Set<DownloadSubscriber>
  fraction: number
  bytes: number
}

const pendingDownloads = new Set<PendingDownload>()
const fetchAudio: HttpFetcher = async (url, options) => {
  const response = await httpFetch(url, options)
  if (![502, 503, 504].includes(response.status)) return response
  await response.body?.cancel()
  options?.signal?.throwIfAborted()
  return httpFetch(url, options)
}

/** Each subscriber owns its decoder input and may cancel independently. */
export async function readAudio(
  source: string,
  signal: AbortSignal,
  onProgress: (progress: number) => void,
  options: AudioReadOptions,
  cache: BeatAudioCache = sharedAudioCache,
): Promise<ArrayBuffer> {
  signal.throwIfAborted()
  const maximum = options.maxAudioBytes ?? MAX_AUDIO_BYTES
  const fetcher = options.fetcher ?? fetchAudio
  const timeout = options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS
  const capacity = Math.max(maximum, MAX_AUDIO_BYTES)
  const existing = [...pendingDownloads].find(
    (task) =>
      task.source === source &&
      task.cache === cache &&
      task.fetcher === fetcher &&
      task.timeout === timeout &&
      task.capacity === capacity,
  )
  const task: PendingDownload = existing ?? {
    source,
    cache,
    fetcher,
    timeout,
    capacity,
    controller: new AbortController(),
    subscribers: new Set(),
    bytes: 0,
    fraction: 0,
  }
  const result = new Promise<ArrayBuffer>((resolve, reject) => {
    const detach = () => {
      signal.removeEventListener('abort', abort)
      task.subscribers.delete(subscriber)
      if (!task.subscribers.size && pendingDownloads.delete(task)) {
        task.controller.abort()
      }
    }
    const abort = () => subscriber.reject(abortError())
    const subscriber: DownloadSubscriber = {
      progress(fraction, bytes) {
        if (bytes > maximum) subscriber.reject(new Error('这首歌曲文件较大，已跳过音频准备'))
        else onProgress(fraction)
      },
      resolve(bytes) {
        detach()
        resolve(bytes)
      },
      reject(error) {
        detach()
        reject(error)
      },
    }
    task.subscribers.add(subscriber)
    signal.addEventListener('abort', abort, { once: true })
    if (existing) subscriber.progress(task.fraction, task.bytes)
  })
  if (!existing) {
    pendingDownloads.add(task)
    void downloadAudio(
      source,
      task.controller.signal,
      (fraction, bytes) => {
        task.fraction = fraction
        task.bytes = Math.max(task.bytes, bytes)
        for (const subscriber of task.subscribers) subscriber.progress(fraction, task.bytes)
      },
      { fetcher, fetchTimeoutMs: timeout, maxAudioBytes: capacity },
    )
      .then((data) => {
        if (!task.subscribers.size) return
        cache.putEncoded(source, data)
        for (const subscriber of task.subscribers) {
          subscriber.resolve(task.subscribers.size === 1 ? data : data.slice(0))
        }
      })
      .catch((error) => {
        for (const subscriber of task.subscribers) subscriber.reject(error)
      })
  }
  return result
}

function decodeAudio(encoded: ArrayBuffer, sampleRate = 48000): Promise<AudioBuffer> {
  if (typeof OfflineAudioContext === 'undefined')
    throw new Error('此浏览器无法预分析音频，播放不受影响')
  // This context only decodes; it never connects to the playback graph or audio hardware.
  const context = new OfflineAudioContext(1, 1, sampleRate)
  return context.decodeAudioData(encoded)
}

function decodeSerially(
  encoded: ArrayBuffer,
  signal: AbortSignal,
  decoder: AudioDecoder,
  lane: object,
): Promise<AudioBuffer> {
  // A cancelled native decode still owns its PCM allocation until it settles.
  // Queue behind that actual work, never behind the caller's abort/timeout race.
  let pendingData: ArrayBuffer | null = encoded
  const release = (): void => {
    pendingData = null
  }
  signal.addEventListener('abort', release, { once: true })
  if (signal.aborted) release()
  const previous = decoderQueues.get(lane) ?? Promise.resolve()
  const work = previous.then(() => {
    signal.throwIfAborted()
    if (!pendingData) throw abortError()
    const data = pendingData
    pendingData = null
    return decoder(data)
  })
  const tail = work.then(
    () => undefined,
    () => undefined,
  )
  decoderQueues.set(lane, tail)
  void tail.then(() => {
    signal.removeEventListener('abort', release)
    if (decoderQueues.get(lane) === tail) decoderQueues.delete(lane)
  })
  return work
}

export async function decodeAudioSource(
  encoded: ArrayBuffer,
  signal: AbortSignal,
  options: {
    decode?: AudioDecoder
    decodeTimeoutMs?: number
    context?: AudioContext
    sampleRate?: number
  } = {},
): Promise<AudioBuffer> {
  const context = options.context
  const decoder =
    options.decode ??
    (context && context.sampleRate !== 48000
      ? (bytes: ArrayBuffer) => context.decodeAudioData(bytes)
      : (bytes: ArrayBuffer) => decodeAudio(bytes, options.sampleRate))
  const decodeController = new AbortController()
  const abort = (): void => decodeController.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    return await cancellable(
      () =>
        decodeSerially(
          encoded,
          decodeController.signal,
          decoder,
          options.decode ?? nativeDecodeLane,
        ),
      decodeController.signal,
      options.decodeTimeoutMs ?? DECODE_TIMEOUT_MS,
      '音频解码超时',
    )
  } finally {
    signal.removeEventListener('abort', abort)
    // Timed-out queued jobs must not start a native decode later.
    decodeController.abort()
  }
}

function copyAlbumTail(channels: readonly Float32Array<ArrayBuffer>[], context: AudioContext) {
  const length = channels[0]!.length
  const firstFrame = Math.max(0, length - 4 * context.sampleRate)
  const buffer = context.createBuffer(channels.length, length - firstFrame, context.sampleRate)
  channels.forEach((channel, index) => buffer.copyToChannel(channel.subarray(firstFrame), index))
  return { buffer, firstFrame }
}

function copyCachedTrack(
  source: string,
  context: AudioContext,
  duration: number,
  tailOnly: boolean,
  signal: AbortSignal,
) {
  const cached = sharedAudioCache.peekPcm(source)
  const length = cached?.channels[0]?.length ?? 0
  if (
    !cached ||
    cached.sampleRate !== context.sampleRate ||
    !length ||
    cached.channels.length > 2 ||
    length * cached.channels.length > MAX_ALBUM_SAMPLES ||
    cached.channels.some((channel) => channel.length !== length) ||
    Math.abs(length / context.sampleRate - duration) > 0.25
  )
    return null
  if (tailOnly) return copyAlbumTail(cached.channels, context)

  // Keep the identity, but let an evicted entry be freed while this tab is suspended.
  const buffer = context.createBuffer(cached.channels.length, length, context.sampleRate)
  return fillPlaybackBuffer(source, new WeakSet([cached]), buffer, signal)
}

/** Analysis may take the channels back and transfer them to a worker between slices. */
async function fillPlaybackBuffer(
  source: string,
  original: WeakSet<BeatAudioData>,
  buffer: AudioBuffer,
  signal: AbortSignal,
) {
  const chunkFrames = 262144
  for (let frame = 0; frame < buffer.length; frame += chunkFrames) {
    if (frame > 0) {
      await (globalThis.scheduler?.yield?.() ?? new Promise<void>((done) => setTimeout(done, 0)))
      signal.throwIfAborted()
    }
    const cached = sharedAudioCache.peekPcm(source)
    if (
      !cached ||
      !original.has(cached) ||
      cached.channels.some((channel) => channel.length !== buffer.length)
    )
      return null
    cached.channels.forEach((channel, index) =>
      buffer.copyToChannel(channel.subarray(frame, frame + chunkFrames), index, frame),
    )
  }
  return { buffer, firstFrame: 0 }
}

/** Decode at the playback device's rate, sharing compressed pages with analysis.
 * Keep only the last four seconds of a track already playing through a media element. */
export async function readAlbumAudio(
  source: string,
  duration: number,
  context: AudioContext,
  tailOnly: boolean,
  signal: AbortSignal,
  onPhase?: (phase: 'read' | 'decode') => void,
): Promise<{ buffer: AudioBuffer; firstFrame: number }> {
  if (
    !(
      duration > 0 &&
      Number.isFinite(duration) &&
      (tailOnly ? Math.min(4, duration) : duration) * context.sampleRate * 2 <= MAX_ALBUM_SAMPLES
    )
  )
    throw new Error('Album PCM exceeds playback budget')
  signal.throwIfAborted()
  const cached = await copyCachedTrack(source, context, duration, tailOnly, signal)
  signal.throwIfAborted()
  if (cached) return cached
  onPhase?.('read')
  const streamed = await probeAudio(source, duration, signal, tailOnly ? 'tail' : 'album', {
    context,
    onDecode: () => onPhase?.('decode'),
  })
  signal.throwIfAborted()
  if (streamed?.playback) return streamed.playback
  if (duration * context.sampleRate * 2 > MAX_ALBUM_SAMPLES)
    throw new Error('Album PCM exceeds playback budget')
  let encoded = sharedAudioCache.readEncoded(source)
  if (!encoded) {
    encoded = await readAudio(source, signal, () => {}, {
      maxAudioBytes: 32 * 1024 * 1024,
    })
    signal.throwIfAborted()
  }
  if (encoded.byteLength > 32 * 1024 * 1024) throw new Error('Album source exceeds playback budget')
  onPhase?.('decode')
  const audio = await decodeAudioSource(encoded, signal, { context })
  signal.throwIfAborted()
  if (
    audio.numberOfChannels > 2 ||
    audio.length * audio.numberOfChannels > MAX_ALBUM_SAMPLES ||
    Math.abs(audio.duration - duration) > 0.25
  )
    throw new Error('Album PCM does not match the buffered track')
  if (!tailOnly) return { buffer: audio, firstFrame: 0 }
  return copyAlbumTail(
    Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)),
    context,
  )
}
