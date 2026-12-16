import { UnsupportedAudio, type PacketSource } from '../core/audio/packet-reader'
import { PCM_BLOCK_FRAMES } from '../core/audio/resample'

/** A decoder can accept chunks without ever emitting a frame. Neither a
 * stalled output callback nor a hung flush should own a worker indefinitely. */
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UnsupportedAudio()), 5000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

type OnSamples = (left: Float32Array, right: Float32Array, first: number) => void

/** DecodeQueueSize alone may reach zero before output callbacks run. Bound
 * both queued chunks and pending audio, and release every AudioData in finally. */
export async function decodePackets(
  packets: PacketSource,
  consume: OnSamples,
  stop: () => boolean,
  metrics: { pcmBytes?: number } = {},
  drain?: () => Promise<void> | undefined,
): Promise<boolean> {
  if (typeof AudioDecoder === 'undefined' || typeof EncodedAudioChunk === 'undefined')
    throw new UnsupportedAudio()
  try {
    if (!(await bounded(AudioDecoder.isConfigSupported(packets.config))).supported)
      throw new UnsupportedAudio()
  } catch {
    throw new UnsupportedAudio()
  }
  const { numberOfChannels, sampleRate } = packets.config
  const left = new Float32Array(PCM_BLOCK_FRAMES)
  const right = new Float32Array(PCM_BLOCK_FRAMES)
  let offset: number | undefined
  let failure: unknown
  let notify: (() => void) | undefined
  let outstanding = 0
  let finished = false
  const decoder = new AudioDecoder({
    error() {
      failure = new UnsupportedAudio()
      notify?.()
    },
    output(audio) {
      try {
        if (stop() || failure) return
        if (
          audio.sampleRate !== sampleRate ||
          audio.numberOfChannels !== numberOfChannels ||
          offset === undefined
        )
          throw new UnsupportedAudio()
        const start = offset
        offset += audio.numberOfFrames
        const end = Math.min(audio.numberOfFrames, (packets.samples ?? Infinity) - start)
        for (let from = Math.max(0, -start); from < end && !stop(); from += PCM_BLOCK_FRAMES) {
          const size = Math.min(PCM_BLOCK_FRAMES, end - from)
          const copy = { format: 'f32-planar' as const, frameOffset: from, frameCount: size }
          audio.copyTo(left, { ...copy, planeIndex: 0 })
          if (numberOfChannels === 2) audio.copyTo(right, { ...copy, planeIndex: 1 })
          const a = left.subarray(0, size)
          const b = numberOfChannels === 1 ? a : right.subarray(0, size)
          metrics.pcmBytes = Math.max(metrics.pcmBytes ?? 0, size * numberOfChannels * 4)
          consume(a, b, start + from)
        }
      } catch (error) {
        failure = error
      } finally {
        audio.close()
        outstanding--
        notify?.()
      }
    },
  })
  try {
    decoder.configure(packets.config)
    while (!stop()) {
      if (failure) throw failure
      const pending = drain?.()
      if (pending) await bounded(pending)
      const packet = await packets.next()
      if (failure) throw failure
      if (!packet) {
        finished = true
        break
      }
      if (stop()) break
      offset ??= packet.sample
      outstanding++
      decoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: Math.round((packet.sample * 1e6) / sampleRate),
          data: packet.bytes,
        }),
      )
      if (outstanding >= 8 || decoder.decodeQueueSize >= 8) {
        try {
          await bounded(
            new Promise<void>((resolve) => {
              notify = resolve
            }),
          )
        } finally {
          notify = undefined
        }
      }
    }
    if (finished && !stop()) await bounded(decoder.flush())
    if (failure) throw failure
    return finished && !stop()
  } catch (error) {
    if (failure) throw failure
    if (error instanceof DOMException && error.name !== 'AbortError') throw new UnsupportedAudio()
    throw error
  } finally {
    if (decoder.state !== 'closed') decoder.close()
  }
}
