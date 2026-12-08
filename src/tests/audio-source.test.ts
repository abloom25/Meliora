import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AudioNetworkError,
  decodeAudioSource,
  readAlbumAudio,
  readAudio,
} from '../platform/web/audio-source'
import { createBeatAudioCache, sharedAudioCache } from '../platform/web/beat-audio-cache'
import type { HttpFetcher } from '../services/http'

describe('album PCM reuse', () => {
  const source = '/analysis-cache.wav'
  const sampleRate = 44100
  const frames = 6 * sampleRate
  afterEach(() => sharedAudioCache.delete(source))

  function setup(channels = 2, rate = sampleRate, length = frames) {
    const data = Array.from({ length: channels }, (_, channel) =>
      Float32Array.from({ length }, (_, i) => channel + i / length),
    )
    sharedAudioCache.putPcm(source, { channels: data, sampleRate: rate })
    sharedAudioCache.putEncoded(source, new ArrayBuffer(4))
    const decoded = { length: frames, numberOfChannels: 2, duration: 6 } as AudioBuffer
    const decode = vi.fn().mockResolvedValue(decoded)
    const createBuffer = vi.fn((count: number, size: number) => {
      const output = Array.from({ length: count }, () => new Float32Array(size))
      return {
        length: size,
        getChannelData: (i: number) => output[i],
        copyToChannel: (samples: Float32Array, i: number, offset = 0) =>
          output[i]!.set(samples, offset),
      }
    })
    const context = { sampleRate, createBuffer, decodeAudioData: decode } as unknown as AudioContext
    const abort = new AbortController()
    return {
      data,
      decode,
      decoded,
      abort,
      createBuffer,
      read: (tail = false) => readAlbumAudio(source, 6, context, tail, abort.signal),
    }
  }

  it.each([false, true])(
    'copies the expected stereo samples into independent playback storage (tail=%s)',
    async (tail) => {
      const { data, decode, read } = setup()
      const { buffer, firstFrame } = await read(tail)
      expect(firstFrame).toBe(tail ? 2 * sampleRate : 0)
      for (const [index, channel] of data.entries()) {
        const output = buffer.getChannelData(index)
        expect(output.length).toBe(frames - firstFrame)
        expect(output[0]).toBe(channel[firstFrame])
        expect(output.at(-1)).toBe(channel.at(-1))
        expect(output.buffer).not.toBe(channel.buffer)
      }
      expect(sharedAudioCache.peekPcm(source)?.channels[0]).toBe(data[0])
      expect(decode).not.toHaveBeenCalled()
    },
  )

  it.each([
    [2, 48000, frames],
    [3, sampleRate, frames],
    [2, sampleRate, frames / 2],
  ])(
    'falls back for incompatible PCM (%i channels, %i Hz, %i frames)',
    async (channels, rate, length) => {
      const { read, decoded, createBuffer } = setup(channels, rate, length)
      expect((await read()).buffer).toBe(decoded)
      expect(createBuffer).not.toHaveBeenCalled()
    },
  )

  it('falls back if analysis takes the PCM while a copy is yielding', async () => {
    const { read, decode, decoded } = setup()
    const pending = read()
    const taken = sharedAudioCache.takePcm(source)!
    structuredClone(taken.channels, { transfer: taken.channels.map((c) => c.buffer) })
    expect((await pending).buffer).toBe(decoded)
    expect(decode).toHaveBeenCalledOnce()
  })

  it('discards a cancelled copy without starting another decode', async () => {
    const { read, abort, decode } = setup()
    const pending = read()
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(decode).not.toHaveBeenCalled()
  })
})

describe('in-flight audio reads', () => {
  it.each([
    [503, true],
    [408, true],
    [403, false],
    [206, false],
  ])('classifies HTTP %i for preparation recovery', async (status, transient) => {
    const fetcher = vi.fn<HttpFetcher>().mockResolvedValue(new Response(null, { status }))
    const read = readAudio('/error', new AbortController().signal, () => {}, { fetcher })
    if (transient) await expect(read).rejects.toBeInstanceOf(AudioNetworkError)
    else await expect(read).rejects.not.toBeInstanceOf(AudioNetworkError)
  })
  it('keeps a shared reader alive until its last consumer leaves and permits an immediate retry', async () => {
    const cache = createBeatAudioCache()
    const fetcher = vi.fn<HttpFetcher>(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init!.signal!.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          ),
        ),
    )
    const read = (signal: AbortSignal) => readAudio('/shared', signal, () => {}, { fetcher }, cache)
    const a = new AbortController(),
      b = new AbortController()
    const first = read(a.signal),
      second = read(b.signal)
    expect(fetcher).toHaveBeenCalledOnce()
    a.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(false)
    b.abort()
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true)
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array([9])))
    const retry = read(new AbortController().signal)
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(new Uint8Array(await retry)).toEqual(new Uint8Array([9]))
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('enforces each byte budget independently on the same stream', async () => {
    const cache = createBeatAudioCache()
    const fetcher = vi.fn<HttpFetcher>().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
    const signal = new AbortController().signal
    const small = readAudio('/limits', signal, () => {}, { fetcher, maxAudioBytes: 2 }, cache)
    const large = readAudio('/limits', signal, () => {}, { fetcher, maxAudioBytes: 8 }, cache)
    await expect(small).rejects.toThrow('文件较大')
    expect(new Uint8Array(await large)).toEqual(new Uint8Array([1, 2, 3]))
    expect(fetcher).toHaveBeenCalledOnce()
  })
})

describe('shared native decode queue', () => {
  it('cancels callers promptly but holds the native slot until decoding actually finishes', async () => {
    let finish!: (buffer: AudioBuffer) => void
    const buffer = {} as AudioBuffer
    const first = vi.fn(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          finish = resolve
        }),
    )
    const second = vi.fn(async () => buffer)
    const context = (sampleRate: number, decodeAudioData: typeof first) =>
      ({ sampleRate, decodeAudioData }) as unknown as AudioContext
    const abort = new AbortController()
    const firstRead = decodeAudioSource(new ArrayBuffer(8), abort.signal, {
      context: context(44100, first),
    })
    await vi.waitFor(() => expect(first).toHaveBeenCalledOnce())
    abort.abort()
    await expect(firstRead).rejects.toMatchObject({ name: 'AbortError' })
    const options = { context: context(96000, second) }
    // A timed-out waiter must never start decoding, even after the slot is freed.
    const signal = new AbortController().signal
    await expect(
      decodeAudioSource(new ArrayBuffer(8), signal, { ...options, decodeTimeoutMs: 5 }),
    ).rejects.toThrow('超时')
    const next = decodeAudioSource(new ArrayBuffer(8), signal, options)
    expect(second).not.toHaveBeenCalled()
    finish(buffer)
    await expect(next).resolves.toBe(buffer)
    expect(second).toHaveBeenCalledOnce()
  })
})
