import {
  AAC_RATES,
  AudioCursor,
  fourCC,
  unsigned,
  UnsupportedAudio,
  type PacketConfig,
  type PacketSource,
} from './packet-bytes'

// Non-fragmented AAC-LC. Walk box boundaries without retaining mdat, artwork,
// video tracks or unrelated metadata. Cap all audio sample tables combined.
interface Box {
  kind: string
  start: number
  end: number
}
const LIMIT = 512 * 1024 * 1024
const TABLE_LIMIT = 2 * 1024 * 1024
const SAMPLES = 1024

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new UnsupportedAudio()
}

async function findBoxes(cursor: AudioCursor, box: Box, only?: string): Promise<Box[]> {
  const children: Box[] = []
  cursor.seek(box.start)
  for (let i = 0; cursor.position < box.end; i++) {
    requireValid(i < 1024 && box.end - cursor.position >= 8)
    const at = cursor.position
    const header = await cursor.take(8)
    let size = unsigned(header, 0, 4)
    const kind = fourCC(header, 4)
    if (size === 1) size = unsigned(await cursor.take(8), 0, 8)
    const end = size ? at + size : box.end
    requireValid(end >= cursor.position && end <= box.end && Number.isSafeInteger(end))
    const child = { start: cursor.position, end, kind }
    if (kind === only) return [child]
    children.push(child)
    cursor.seek(end)
  }
  if (only) throw new UnsupportedAudio()
  return children
}

function required(boxes: Box[], kind: string): Box {
  const box = boxes.find((b) => b.kind === kind)
  requireValid(box)
  return box
}

async function data(cursor: AudioCursor, box: Box, max = 1024): Promise<Uint8Array<ArrayBuffer>> {
  const size = box.end - box.start
  requireValid(size > 0 && size <= max)
  cursor.seek(box.start)
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i += 65536) bytes.set(await cursor.take(Math.min(65536, size - i)), i)
  return bytes
}

function descriptor(bytes: Uint8Array, at: number, tag: number): Uint8Array {
  requireValid(bytes[at++] === tag)
  let length = 0
  for (let i = 0; i < 4; i++) {
    const b = bytes[at++]!
    length = length * 128 + (b & 127)
    if (!(b & 128)) {
      requireValid(length && at + length <= bytes.length)
      return bytes.subarray(at, at + length)
    }
  }
  throw new UnsupportedAudio()
}

function configuration(stsd: Uint8Array): PacketConfig {
  requireValid(
    unsigned(stsd, 4, 4) === 1 && fourCC(stsd, 12) === 'mp4a' && unsigned(stsd, 24, 2) === 0,
  )
  const end = 8 + unsigned(stsd, 8, 4)
  requireValid(end <= stsd.length)
  for (let at = 44; at + 8 <= end; ) {
    const size = unsigned(stsd, at, 4)
    requireValid(size >= 8 && at + size <= end)
    if (fourCC(stsd, at + 4) === 'esds') {
      const es = descriptor(stsd.subarray(at, at + size), 12, 3)
      const flags = es[2]!
      let off = 3 + (flags & 128 ? 2 : 0)
      if (flags & 64) off += 1 + es[off]!
      if (flags & 32) off += 2
      const decoder = descriptor(es, off, 4)
      requireValid(decoder[0] === 0x40)
      const asc = descriptor(decoder, 13, 5)
      requireValid(asc.length >= 2 && asc.length <= 64 && asc[0]! >> 3 === 2 && !(asc[1]! & 4))
      const sampleRate = AAC_RATES[((asc[0]! & 7) << 1) | (asc[1]! >> 7)]
      const numberOfChannels = (asc[1]! >> 3) & 15
      requireValid(sampleRate && (numberOfChannels === 1 || numberOfChannels === 2))
      return { codec: 'mp4a.40.2', sampleRate, numberOfChannels, description: new Uint8Array(asc) }
    }
    at += size
  }
  throw new UnsupportedAudio()
}

function tableCount(data: Uint8Array, width: number): number {
  const count = unsigned(data, 4, 4)
  requireValid(count > 0 && 8 + width * count === data.length)
  return count
}

/** AAC-LC emits 1024 decoded frames even if the final edit ends mid-packet. */
function trackLength(stts: Uint8Array, count: number): number {
  const entries = tableCount(stts, 8)
  let packets = 0
  let samples = 0
  for (let i = 0; i < entries; i++) {
    const n = unsigned(stts, 8 + 8 * i, 4),
      duration = unsigned(stts, 12 + 8 * i, 4)
    requireValid(
      n > 0 &&
        (duration === SAMPLES ||
          (i === entries - 1 && n === 1 && duration > 0 && duration < SAMPLES)),
    )
    packets += n
    samples += n * duration
  }
  requireValid(packets === count)
  return samples
}

async function audioTrack(cursor: AudioCursor, moov: Box) {
  for (const track of (await findBoxes(cursor, moov)).filter((b) => b.kind === 'trak')) {
    const refs = await findBoxes(cursor, track)
    const media = await findBoxes(cursor, required(refs, 'mdia'))
    const hdlr = required(media, 'hdlr')
    cursor.seek(hdlr.start)
    if (hdlr.end - hdlr.start < 12 || fourCC(await cursor.take(12), 8) !== 'soun') continue
    const mdhd = await data(cursor, required(media, 'mdhd'))
    const timescale = unsigned(mdhd, mdhd[0] === 1 ? 20 : 12, 4)
    let delay = 0
    const edits = refs.find((b) => b.kind === 'edts')
    if (edits) {
      const list = await data(cursor, required(await findBoxes(cursor, edits), 'elst'))
      requireValid(unsigned(list, 4, 4) === 1 && (list[0] === 1 || list[0] === 0))
      const width = list[0] === 1 ? 8 : 4
      delay = unsigned(list, 8 + width, width)
      requireValid(delay >= 0 && delay <= timescale && unsigned(list, 8 + 2 * width, 4) === 65536)
    }
    const minf = await findBoxes(cursor, required(media, 'minf'))
    return { delay, timescale, boxes: await findBoxes(cursor, required(minf, 'stbl')) }
  }
  throw new UnsupportedAudio()
}

export async function mp4Source(
  cursor: AudioCursor,
  startSeconds: number,
  byteLength = LIMIT,
): Promise<PacketSource> {
  const [moov] = await findBoxes(cursor, { kind: 'root', start: 0, end: byteLength }, 'moov')
  const { delay, timescale, boxes } = await audioTrack(cursor, moov!)
  let remaining = TABLE_LIMIT
  async function table(kind: string) {
    const box = required(boxes, kind)
    const bytes = await data(cursor, box, remaining)
    remaining -= bytes.length
    return bytes
  }
  const config = configuration(await table('stsd'))
  requireValid(config.sampleRate === timescale)
  const sizes = await table('stsz')
  const fixed = unsigned(sizes, 4, 4),
    count = unsigned(sizes, 8, 4)
  requireValid(
    count > 0 &&
      count <= (3602 * timescale) / SAMPLES &&
      sizes.length === (fixed ? 12 : 12 + count * 4),
  )
  const samples = trackLength(await table('stts'), count) - delay
  requireValid(samples > 0)
  const wide = boxes.some((b) => b.kind === 'co64')
  const width = wide ? 8 : 4
  const offsets = await table(wide ? 'co64' : 'stco')
  const chunks = tableCount(offsets, width)
  const runs = await table('stsc')
  const groups = tableCount(runs, 12)
  requireValid(unsigned(runs, 8, 4) === 1 && chunks <= count)

  const target = Math.max(0, Math.floor((startSeconds * timescale + delay) / SAMPLES) - 8)
  let chunk = 0,
    group = 0,
    packet = 0,
    until = 0,
    offset = 0
  function nextChunk() {
    requireValid(chunk < chunks)
    if (group + 1 < groups && unsigned(runs, 8 + (group + 1) * 12, 4) === chunk + 1) group++
    const n = unsigned(runs, 12 + group * 12, 4)
    requireValid(n > 0 && packet + n <= count && unsigned(runs, 16 + group * 12, 4) === 1)
    until = packet + n
    offset = unsigned(offsets, 8 + width * chunk, width)
    requireValid(offset > 0 && offset < byteLength)
    chunk++
  }
  return {
    config,
    samples,
    async next() {
      while (packet < count) {
        if (packet === until) nextChunk()
        const size = fixed || unsigned(sizes, 12 + 4 * packet, 4)
        requireValid(size > 0 && size <= 65536 && offset + size <= byteLength)
        const at = offset
        offset += size
        const index = packet++
        if (index < target) continue
        if (cursor.position !== at) cursor.seek(at)
        return { sample: index * SAMPLES - delay, frames: SAMPLES, bytes: await cursor.take(size) }
      }
      return null
    },
  }
}
