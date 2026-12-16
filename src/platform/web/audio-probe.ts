import {
  type ProbeJob,
  type ProbeRequest,
  type ProbeResponse,
  type ProbeGoal,
  MAX_ALBUM_SAMPLES,
} from '../../core/audio/audio-probe'
import { UnsupportedAudio } from '../../core/audio/packet-bytes'
import { cancellable } from './abortable-task'
import { canStreamAudio, createAudioStream, type AudioReadOptions } from './audio-stream'

type ProbeResult = Extract<ProbeResponse, { type: 'result' }> & {
  playback?: { buffer: AudioBuffer; firstFrame: number }
}

/** Decode bounded pages with the same reader and seek index as highlights.
 * Only gapless Web Audio playback takes ownership of a destination AudioBuffer. */
export async function probeAudio(
  url: string,
  duration: number,
  signal: AbortSignal,
  goal: ProbeGoal,
  options: AudioReadOptions & { context?: AudioContext; onDecode?: () => void } = {},
): Promise<ProbeResult | null> {
  signal.throwIfAborted()
  if (!canStreamAudio()) return null
  const source = createAudioStream(url, signal, options)
  try {
    await source.read(0)
  } catch (error) {
    source.close()
    if (error instanceof UnsupportedAudio) return null
    throw error
  }
  const context = options.context
  const job: ProbeJob = {
    type: 'probe',
    duration,
    goal,
    sampleRate: context?.sampleRate ?? 48000,
    anchors: source.index.anchors,
    seekableBytes: source.seekableBytes,
  }
  let worker: Worker
  try {
    worker = new Worker(new URL('../../workers/audio-probe.worker.ts', import.meta.url), {
      type: 'module',
    })
  } catch {
    source.close()
    return null
  }
  let active = true
  let decoding = false
  const post = (message: ProbeRequest, transfer: Transferable[] = []): void =>
    worker.postMessage(message, transfer)
  function decode(): Promise<ProbeResult> {
    return new Promise((resolve, reject) => {
      let playback: ProbeResult['playback']
      let offset = 0
      worker.onerror = worker.onmessageerror = () => reject(new UnsupportedAudio())
      worker.onmessage = (event: MessageEvent<ProbeResponse>) => {
        if (!active || signal.aborted) return
        const message = event.data
        try {
          if (message.type === 'read') {
            void source
              .read(message.offset)
              .then((data) => {
                if (!active || signal.aborted) return
                if (!decoding) {
                  decoding = true
                  options.onDecode?.()
                }
                post({ type: 'bytes', data }, [data.buffer])
              })
              .catch(reject)
          } else if (message.type === 'layout') {
            const { length, channels, firstFrame } = message
            if (
              !context ||
              playback ||
              length < 1 ||
              channels < 1 ||
              channels > 2 ||
              length * channels > MAX_ALBUM_SAMPLES ||
              firstFrame < 0 ||
              Math.abs((length + firstFrame) / context.sampleRate - duration) > 0.25
            )
              throw new Error('专辑衔接的音频长度无效')
            playback = {
              buffer: context.createBuffer(channels, length, context.sampleRate),
              firstFrame,
            }
          } else if (message.type === 'pcm') {
            const buffer = playback?.buffer
            const size = message.data[0]?.length
            if (
              !buffer ||
              !size ||
              offset + size > buffer.length ||
              message.data.length !== buffer.numberOfChannels ||
              message.data.some((c) => c.length !== size)
            )
              throw new Error('专辑衔接的音频片段无效')
            message.data.forEach((channel, i) => buffer.copyToChannel(channel, i, offset))
            offset += size
            post({ type: 'copied' })
          } else if (message.type === 'result') {
            if (playback && offset !== playback.buffer.length) throw new Error('专辑音频不完整')
            if (source.index.anchors.length < message.anchors.length)
              source.index.anchors = message.anchors
            resolve({ ...message, playback })
          } else if (message.type === 'unsupported') reject(new UnsupportedAudio())
          else reject(new Error('分段解码失败，播放不受影响'))
        } catch (error) {
          reject(error)
        }
      }
      post(job)
    })
  }
  try {
    return await cancellable(decode, signal, 120_000, '分段解码超时')
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof UnsupportedAudio) return null
    throw error
  } finally {
    active = false
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
    source.close()
  }
}
