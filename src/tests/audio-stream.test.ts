/// <reference types="node" />
import { webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUDIO_PAGE_BYTES as page,
  createAudioStream,
  streamBufferBytes,
  AudioNetworkError,
} from '../platform/web/audio-stream'
import { UnsupportedAudio } from '../core/audio/packet-reader'

const controllers: AbortController[] = []
function source(
  fetcher: typeof fetch,
  options: { maxAudioBytes?: number; fetchTimeoutMs?: number } = {},
  key = '/song',
) {
  const controller = new AbortController()
  controllers.push(controller)
  return { stream: createAudioStream(key, controller.signal, { fetcher, ...options }), controller }
}

function ranged(length: number, hidden = false) {
  return vi.fn<typeof fetch>(async (_, init) => {
    const requested = new Headers(init?.headers).get('Range')!
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(requested)!
    const start = Number(a)
    const end = Math.min(length, Number(b) + 1)
    if (start >= length)
      return new Response(null, {
        status: 416,
        headers: hidden ? {} : { 'content-range': `bytes */${length}` },
      })
    const bytes = new Uint8Array(end - start)
    for (let i = 0; i < bytes.length; i += page) bytes.fill(((start + i) / page) & 255, i, i + page)
    const headers = new Headers({
      'content-length': String(bytes.length),
      'content-type': 'audio/flac',
    })
    if (!hidden) {
      headers.set('content-range', `bytes ${start}-${end - 1}/${length}`)
      headers.set('etag', '"mix-1"')
    }
    return new Response(bytes, { status: 206, headers })
  })
}
afterEach(() => {
  controllers.splice(0).forEach((c) => c.abort())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('bounded audio range reader', () => {
  it('pulls independent pages, preserves the header, and caps the whole reader cache at 3 MiB', async () => {
    const fetcher = ranged(63 * page + 47)
    const { stream } = source(fetcher)
    const first = await stream.read(15)
    expect(first.length).toBe(page - 15)
    expect(fetcher.mock.calls[0]![1]?.headers).toEqual({
      Accept: 'audio/*',
      Range: 'bytes=0-524287',
    })
    structuredClone(first, { transfer: [first.buffer] })
    for (let i = 1; i < 63; i++) {
      const bytes = await stream.read(i * page)
      expect(bytes[0]).toBe(i)
      expect(bytes.at(-1)).toBe(i)
      expect(streamBufferBytes()).toBeLessThanOrEqual(3 * 1024 * 1024)
    }
    expect((await stream.read(63 * page + 45)).length).toBe(2)
    expect((await stream.read(63 * page + 47)).length).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(8)
    stream.close()
    const reused = source(fetcher).stream
    expect((await reused.read(0)).length).toBe(page)
    expect((await reused.read(55 * page))[0]).toBe(55)
    expect(reused.networkBytes).toBe(0)
    await expect(stream.read(0)).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('coalesces an in-flight page without sharing transferable storage', async () => {
    const fetcher = ranged(10 * page)
    const a = source(fetcher),
      b = source(fetcher)
    const [x, y] = await Promise.all([a.stream.read(0), b.stream.read(0)])
    expect(fetcher).toHaveBeenCalledOnce()
    expect(x.buffer).not.toBe(y.buffer)
    expect(a.stream.index).toBe(b.stream.index)
    a.controller.abort()
    expect((await b.stream.read(page))[0]).toBe(1)
  })
  it('can reissue a shared page when its original consumer leaves', async () => {
    const fetcher = ranged(10 * page).mockImplementationOnce(
      async () => new Promise<Response>(() => {}),
    )
    const a = source(fetcher),
      b = source(fetcher)
    const failure = expect(a.stream.read(0)).rejects.toMatchObject({ name: 'AbortError' })
    const read = b.stream.read(0)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    a.controller.abort()
    await failure
    expect((await read).length).toBe(page)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('streams a 200 response with no length, even on a nonzero first request', async () => {
    const bytes = new Uint8Array(11 * page + 7).fill(27, 10 * page)
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream({
            start(ctrl) {
              for (let i = 0; i < bytes.length; i += 9501) ctrl.enqueue(bytes.subarray(i, i + 9501))
              ctrl.close()
            },
          }),
        ),
    )
    const { stream } = source(fetcher)
    expect((await stream.read(10 * page + 7))[0]).toBe(27)
    expect(await stream.read(11 * page + 5)).toEqual(new Uint8Array([27, 27]))
    expect(stream.index.length).toBe(bytes.length)
    expect(stream.seekableBytes).toBeUndefined()
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('handles hidden CORS range headers and an end on the last partial page', async () => {
    const { stream } = source(ranged(11 * page + 8, true))
    expect((await stream.read(11 * page)).length).toBe(8)
    expect(await stream.identity()).toBeNull()
  })
  it('requires strong content evidence before persisting across signed URL changes', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const fetcher = ranged(page)
    const a = await source(fetcher, {}, '/song?token=a').stream.identity()
    expect(a).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(await source(fetcher, {}, '/song?token=b').stream.identity()).toBe(a)
    expect(await source(fetcher, {}, '/other').stream.identity()).not.toBe(a)
    expect(await source(ranged(page, true)).stream.identity()).toBeNull()
  })
  it('does not join ranges across an entity change', async () => {
    const serve = ranged(12 * page)
    let n = 0
    const fetcher: typeof fetch = async (url, init) => {
      const response = await serve(url, init)
      response.headers.set('etag', `"${++n}"`)
      return response
    }
    const { stream } = source(fetcher)
    await stream.read(0)
    await expect(stream.read(9 * page)).rejects.toThrow('已更换')
    expect(source(fetcher).stream.index.id).not.toBe(stream.index.id)
  })
  it('rejects incorrect offsets, excessive lengths, invalid headers and unsupported responses', async () => {
    const wrong = async () =>
      new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': 'bytes 1-3/99' } })
    await expect(source(wrong).stream.read(0)).rejects.toBeInstanceOf(AudioNetworkError)
    await expect(source(ranged(1000), { maxAudioBytes: 10 }).stream.read(0)).rejects.toThrow('过大')
    await expect(
      source(async () => new Response('a', { headers: { 'content-length': '-1' } })).stream.read(0),
    ).rejects.toThrow('长度无效')
    await expect(
      source(async () => new Response('a', { status: 403 })).stream.read(0),
    ).rejects.toBeInstanceOf(UnsupportedAudio)
    await expect(
      source(
        async () => new Response('a', { headers: { 'content-type': 'text/html' } }),
      ).stream.read(0),
    ).rejects.toBeInstanceOf(AudioNetworkError)
    const { stream } = source(ranged(90))
    await expect(stream.read(NaN)).rejects.toThrow('过大')
    await expect(stream.read(-1)).rejects.toThrow('过大')
  })
  it('interrupts stalled body reads and does not cache their partial page', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const fetcher = ranged(page).mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
    const { stream } = source(fetcher, { fetchTimeoutMs: 100 })
    const check = expect(stream.read(0)).rejects.toThrow('超时')
    await vi.advanceTimersByTimeAsync(101)
    await check
    expect(cancel).toHaveBeenCalledOnce()
    expect((await source(fetcher).stream.read(0)).length).toBe(page)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('retries a transient gateway error once and rejects short transfers', async () => {
    const fetcher = ranged(page).mockResolvedValueOnce(new Response(null, { status: 503 }))
    await source(fetcher).stream.read(0)
    expect(fetcher).toHaveBeenCalledTimes(2)
    const short = async () =>
      new Response(new Uint8Array(4), { headers: { 'content-length': '500' } })
    await expect(source(short).stream.read(0)).rejects.toThrow('传输中断')
  })
})
