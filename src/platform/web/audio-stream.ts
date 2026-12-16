import { LruCache } from '../../core/util/lru-cache'
import { UnsupportedAudio, type AudioAnchor } from '../../core/audio/packet-bytes'
import { httpFetch, type HttpFetcher } from '../../services/http'
import { abortError, cancellable } from './abortable-task'

export class AudioNetworkError extends Error {}
export interface AudioReadOptions {
  fetcher?: HttpFetcher
  fetchTimeoutMs?: number
  maxAudioBytes?: number
}

export function canStreamAudio(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    typeof AudioDecoder !== 'undefined' &&
    typeof EncodedAudioChunk !== 'undefined'
  )
}

// A 512 KiB request amortizes RTT. Read and transfer at most one 64 KiB page
// per worker pull. Servers ignoring Range stay on a single streaming reader.
export const AUDIO_PAGE_BYTES = 64 * 1024
const REQUEST_BYTES = AUDIO_PAGE_BYTES * 8
const MAX_STREAM_BYTES = 512 * 1024 * 1024
const READ_TIMEOUT = 12_000
const PAGE_LIMIT = 48

type BodyReader = Pick<
  ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  'read' | 'releaseLock' | 'cancel'
>

/** Put a hard bound on fetch buffers even for a full 200 response. A byte
 * stream transfers this backing store to read() and returns it with the data.
 * The next read happens only after the previous view has been consumed. */
function boundedReader(body: ReadableStream<Uint8Array<ArrayBuffer>>): BodyReader {
  let reader: ReadableStreamBYOBReader
  try {
    reader = body.getReader({ mode: 'byob' })
  } catch {
    // Older engines and synthetic streams only implement the default reader.
    return body.getReader()
  }
  let buffer = new Uint8Array(AUDIO_PAGE_BYTES)
  return {
    async read() {
      const part = await reader.read(buffer)
      if (!part.done) buffer = new Uint8Array(part.value.buffer)
      return part
    },
    cancel: () => reader.cancel(),
    releaseLock: () => reader.releaseLock(),
  }
}

interface StreamIndex {
  id: number
  length?: number
  rangeable?: boolean
  tag?: string
  anchors: AudioAnchor[]
  expires: number
}

let sequence = 0
const sources = new WeakMap<HttpFetcher, LruCache<string, StreamIndex>>()
// Reserve the three header pages inside the same 3 MiB budget. Large lossless
// songs can evict every ordinary page between successive decode windows.
const headers = new LruCache<string, Uint8Array<ArrayBuffer>>(3)
const pages = new LruCache<string, Uint8Array<ArrayBuffer>>(PAGE_LIMIT - 3)
const pendingPages = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()

export function streamBufferBytes(): number {
  return (pages.size + headers.size) * AUDIO_PAGE_BYTES
}

export function createAudioStream(
  source: string,
  signal: AbortSignal,
  options: AudioReadOptions = {},
) {
  const fetcher = options.fetcher ?? httpFetch
  const timeout = options.fetchTimeoutMs ?? READ_TIMEOUT
  const maxBytes = Math.min(options.maxAudioBytes ?? MAX_STREAM_BYTES, MAX_STREAM_BYTES)
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('音频大小限制无效')
  const indices = sources.get(fetcher) ?? new LruCache<string, StreamIndex>(3)
  sources.set(fetcher, indices)
  const known = indices.get(source)
  const index: StreamIndex =
    known && known.expires > Date.now() ? known : { id: ++sequence, anchors: [], expires: 0 }
  index.expires = Date.now() + 10 * 60_000
  indices.set(source, index)
  let networkBytes = 0
  let fetchMs = 0
  let position = 0
  let rangeEnd = 0
  let reader: BodyReader | null = null
  let pending: Uint8Array<ArrayBuffer> | undefined
  let request: AbortController | null = null
  const lifetime = new AbortController()

  function disconnect(): void {
    request?.abort()
    request = null
    if (reader) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    reader = null
    pending = undefined
  }
  function close(): void {
    signal.removeEventListener('abort', close)
    lifetime.abort()
    disconnect()
  }
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) close()

  function checkBounds(length: number): void {
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes)
      throw new Error('这首歌曲文件过大，已停止高亮分析')
  }
  function changed(): never {
    if (indices.peek(source) === index) indices.delete(source)
    throw new Error('音频来源已更换，请重新构建高亮')
  }

  async function open(start: number): Promise<void> {
    disconnect()
    const end = Math.min(maxBytes, start + REQUEST_BYTES, index.length ?? Infinity)
    const controller = (request = new AbortController())
    const init = {
      signal: controller.signal,
      cache: 'default' as const,
      headers: { Accept: 'audio/*', Range: `bytes=${start}-${end - 1}` },
    }
    let response = await fetcher(source, init)
    if ([502, 503, 504].includes(response.status)) {
      void response.body?.cancel().catch(() => {})
      controller.signal.throwIfAborted()
      response = await fetcher(source, init)
    }
    controller.signal.throwIfAborted()
    if (
      response.status === 416 &&
      start > 0 &&
      !index.length &&
      (response.headers.get('content-range') === `bytes */${start}` ||
        (!response.headers.has('content-range') && start === position && position === rangeEnd))
    ) {
      index.length = start
      void response.body?.cancel().catch(() => {})
      return
    }
    if (
      !response.ok ||
      !response.body ||
      /text\/html|application\/json|mpegurl/i.test(response.headers.get('content-type') ?? '')
    ) {
      void response.body?.cancel().catch(() => {})
      if ([400, 403, 405, 416].includes(response.status)) throw new UnsupportedAudio()
      throw new AudioNetworkError('暂时无法分段读取音频，播放不受影响')
    }
    const partial = response.status === 206
    index.rangeable = partial
    const range = response.headers.get('content-range')
    const declared = Number(response.headers.get('content-length'))
    if (!Number.isSafeInteger(declared) || declared < 0)
      throw new AudioNetworkError('分段音频长度无效')
    const tag = response.headers.get('etag')
    if (tag && !tag.startsWith('W/')) {
      if (index.tag && index.tag !== tag) changed()
      index.tag = tag
    }
    let length = 0
    if (partial && range) {
      const parts = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(range)
      if (
        !parts ||
        +parts[1] !== start ||
        +parts[2] < start ||
        +parts[2] >= end ||
        (declared && +parts[2] - start + 1 !== declared)
      )
        throw new AudioNetworkError('分段音频位置不匹配')
      rangeEnd = +parts[2] + 1
      length = Number(parts[3]) || 0
      if (length && rangeEnd > length) changed()
    } else if (partial) {
      // Cross-origin CDNs may expose Content-Length but hide Content-Range.
      if (declared > end - start) throw new UnsupportedAudio()
      rangeEnd = declared ? start + declared : end
    } else {
      length = declared
      rangeEnd = length || maxBytes
    }
    if (length) {
      checkBounds(length)
      if (index.length && index.length !== length) changed()
      index.length = length
    }
    position = partial ? start : 0
    reader = boundedReader(response.body)
  }

  async function copy(offset: number): Promise<Uint8Array<ArrayBuffer>> {
    const page = new Uint8Array(AUDIO_PAGE_BYTES)
    let filled = 0
    while (filled < page.length) {
      lifetime.signal.throwIfAborted()
      const at = offset + filled
      if (index.length !== undefined && at >= index.length) break
      checkBounds(at + 1)
      if (!reader || position > at || at >= rangeEnd) await open(at)
      if (!reader) break
      // If metadata lives at the end of this request (a small M4A), keep
      // intervening pages in the bounded cache instead of re-fetching them.
      if (
        position % AUDIO_PAGE_BYTES === 0 &&
        at - position >= AUDIO_PAGE_BYTES &&
        at - position <= REQUEST_BYTES &&
        at < rangeEnd
      ) {
        const previous = position
        const skipped = await copy(previous)
        if (!skipped.length) break
        const cache = previous === 0 ? headers : pages
        cache.set(`${index.id}/${previous}`, skipped)
        continue
      }
      if (!pending?.length) {
        const activeReader: BodyReader = reader
        const chunk = await activeReader.read()
        // Cancelling a reader after a timeout resolves its pending read with
        // done=true. That is not EOF and must not shrink the shared file index.
        if (reader !== activeReader) throw abortError()
        lifetime.signal.throwIfAborted()
        if (chunk.done) {
          if (
            (index.length !== undefined && position < Math.min(index.length, rangeEnd)) ||
            position < at
          )
            throw new AudioNetworkError('音频传输中断，请稍后重试')
          index.length = position
          disconnect()
          break
        }
        pending = chunk.value
        networkBytes += pending.length
        checkBounds(position + pending.length)
        if (position + pending.length > rangeEnd) throw new AudioNetworkError('分段音频长度不匹配')
      }
      // A 200 response can ignore a seek. Skip its bytes without retaining them.
      const skip = Math.min(pending.length, at - position)
      position += skip
      pending = pending.subarray(skip)
      if (position < at) continue
      const count = Math.min(pending.length, page.length - filled)
      page.set(pending.subarray(0, count), filled)
      position += count
      filled += count
      pending = pending.subarray(count)
    }
    return page.subarray(0, filled)
  }

  async function read(offset: number): Promise<Uint8Array<ArrayBuffer>> {
    lifetime.signal.throwIfAborted()
    checkBounds(offset)
    if (index.length !== undefined) {
      checkBounds(index.length)
      if (offset >= index.length) return new Uint8Array()
    }
    const start = Math.floor(offset / AUDIO_PAGE_BYTES) * AUDIO_PAGE_BYTES
    const key = `${index.id}/${start}`
    const cache = start === 0 ? headers : pages
    let page = cache.get(key)
    // An album transition and foreground analysis can request the same page.
    // Subscribers never transfer (and detach) a cache-owned ArrayBuffer.
    const other = pendingPages.get(key)
    if (!page && other) {
      try {
        page = await cancellable(() => other, lifetime.signal, timeout, '分段读取音频超时')
      } catch (error) {
        lifetime.signal.throwIfAborted()
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
      }
    }
    if (!page) {
      const before = performance.now()
      try {
        const task = cancellable(() => copy(start), lifetime.signal, timeout, '分段读取音频超时')
        pendingPages.set(key, task)
        try {
          page = await task
        } finally {
          if (pendingPages.get(key) === task) pendingPages.delete(key)
        }
        lifetime.signal.throwIfAborted()
        if (page.length) cache.set(key, page)
      } catch (error) {
        disconnect()
        if (lifetime.signal.aborted) throw abortError()
        if (error instanceof TypeError)
          throw new AudioNetworkError('当前音源不允许读取音频或网络中断，播放不受影响', {
            cause: error,
          })
        throw error
      } finally {
        fetchMs += performance.now() - before
      }
    }
    if (index.length !== undefined) checkBounds(index.length)
    checkBounds(start + page.length)
    return page.slice(offset - start)
  }

  /** Only a strong entity validator plus the actual first page can authorize
   * a cross-visit result. Never treat a title, duration or URL alone as content. */
  async function identity(): Promise<string | null> {
    const head = await read(0)
    if (!index.tag || !index.length || !head.length || !globalThis.crypto?.subtle) return null
    const url = new URL(source, window.location.href)
    const prefix = new TextEncoder().encode(
      JSON.stringify([url.origin, url.pathname, index.tag, index.length]),
    )
    const bytes = new Uint8Array(prefix.length + head.length)
    bytes.set(prefix)
    bytes.set(head, prefix.length)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return (
      'sha256:' +
      Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('')
    )
  }

  return {
    read,
    close,
    identity,
    index,
    get seekableBytes(): number | undefined {
      return index.rangeable ? index.length : undefined
    },
    get networkBytes(): number {
      return networkBytes
    },
    get fetchMs(): number {
      return fetchMs
    },
  }
}

export type AudioStream = ReturnType<typeof createAudioStream>
