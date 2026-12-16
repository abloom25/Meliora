import {
  AudioCursor,
  UnsupportedAudio,
  fourCC,
  unsigned,
  priorAnchor,
  rememberAnchor,
  type AudioPacket,
  type PacketSource,
  type AudioAnchor,
} from './packet-bytes'

const RATE = 48000
const MAX_PAGE = 27 + 255 + 255 * 255
const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i << 24
  for (let bit = 0; bit < 8; bit++) c = (c << 1) ^ (c >>> 31 ? 0x04c11db7 : 0)
  return c >>> 0
})

function validCrc(data: Uint8Array): boolean {
  let crc = 0
  for (let i = 0; i < data.length; i++) {
    const byte = i >= 22 && i < 26 ? 0 : data[i]!
    crc = (crc << 8) ^ CRC[(crc >>> 24) ^ byte]!
  }
  return crc >>> 0 === unsigned(data, 22, 4, true)
}

function duration(bytes: Uint8Array): number {
  if (!bytes.length) throw new UnsupportedAudio()
  const mode = bytes[0]! >> 3
  const count = bytes[0]! & 3
  const frames = count === 0 ? 1 : count === 3 ? bytes[1]! & 63 : 2
  const unit =
    mode < 12
      ? [480, 960, 1920, 2880][mode & 3]!
      : mode < 16
        ? 480 << (mode & 1)
        : 120 << (mode & 3)
  if (!frames || frames * unit > 5760) throw new UnsupportedAudio()
  return frames * unit
}

async function readPage(cursor: AudioCursor) {
  if (!(await cursor.ensure(27)) || fourCC(cursor.bytes) !== 'OggS' || cursor.bytes[4] !== 0)
    throw new UnsupportedAudio()
  const start = 27 + cursor.bytes[26]!
  if (!(await cursor.ensure(start))) throw new UnsupportedAudio()
  const lacing = cursor.bytes.subarray(27, start)
  const size = lacing.reduce((a, b) => a + b, 0)
  const bytes = await cursor.take(start + size)
  if (!validCrc(bytes)) throw new UnsupportedAudio()
  return {
    flags: bytes[5]!,
    granule: unsigned(bytes, 6, 8, true),
    serial: unsigned(bytes, 14, 4, true),
    sequence: unsigned(bytes, 18, 4, true),
    body: bytes.subarray(start),
    lacing,
  }
}

async function ending(cursor: AudioCursor, length: number, serial: number): Promise<number> {
  const origin = cursor.position
  const count = Math.min(length, MAX_PAGE)
  cursor.seek(length - count)
  const bytes = await cursor.take(count)
  cursor.seek(origin)
  for (let at = bytes.length - 27; at >= 0; at--) {
    if (
      bytes[at] !== 79 ||
      fourCC(bytes, at) !== 'OggS' ||
      !(bytes[at + 5]! & 4) ||
      unsigned(bytes, at + 14, 4, true) !== serial
    )
      continue
    if (validCrc(bytes.subarray(at))) return unsigned(bytes, at + 6, 8, true)
  }
  throw new UnsupportedAudio()
}

/** One mono or stereo Opus logical stream. WebCodecs receives raw packets,
 * so pre-skip, the seek pre-roll and end trimming are applied exactly once. */
export async function opusSource(
  cursor: AudioCursor,
  startSeconds: number,
  anchors: AudioAnchor[],
  seekableBytes?: number,
  exactLength = false,
): Promise<PacketSource> {
  const head = await readPage(cursor)
  const data = head.body
  if (
    head.flags !== 2 ||
    head.sequence !== 0 ||
    data.length !== 19 ||
    fourCC(data) !== 'Opus' ||
    fourCC(data, 4) !== 'Head' ||
    data[8] !== 1 ||
    data[18] !== 0 ||
    unsigned(data, 16, 2, true) !== 0 ||
    ![1, 2].includes(data[9]!)
  )
    throw new UnsupportedAudio()
  const delay = unsigned(data, 10, 2, true)
  let sequence = head.sequence
  for (let i = 0; ; i++) {
    if (i > 128) throw new UnsupportedAudio()
    const tags = await readPage(cursor)
    if (
      tags.serial !== head.serial ||
      tags.sequence !== ++sequence ||
      !tags.lacing.length ||
      (i === 0 && (fourCC(tags.body) !== 'Opus' || fourCC(tags.body, 4) !== 'Tags')) ||
      tags.lacing.subarray(0, -1).some((x) => x !== 255)
    )
      throw new UnsupportedAudio()
    if (tags.lacing.at(-1)! < 255) break
  }
  const target = Math.max(-delay, Math.floor((startSeconds - 0.12) * RATE))
  let sample = -delay
  const packets: AudioPacket[] = []
  let held: Uint8Array<ArrayBuffer> = new Uint8Array()
  let finished = false
  let index = 0
  const source: PacketSource = {
    config: { codec: 'opus', sampleRate: RATE, numberOfChannels: data[9]! },
    async next() {
      while (index === packets.length) {
        if (finished) return null
        packets.length = index = 0
        const offset = cursor.position
        const page = await readPage(cursor)
        if (
          page.serial !== head.serial ||
          !!(page.flags & 1) !== !!held.length ||
          (sequence >= 0 && page.sequence !== sequence + 1)
        )
          throw new UnsupportedAudio()
        sequence = page.sequence
        if (!held.length) rememberAnchor(anchors, sample, offset, RATE)
        const before = sample
        let at = 0,
          first = 0
        for (const size of page.lacing) {
          at += size
          if (size === 255) continue
          let bytes = page.body.subarray(first, at)
          if (held.length) {
            const merged = new Uint8Array(held.length + bytes.length)
            merged.set(held)
            merged.set(bytes, held.length)
            held = new Uint8Array()
            bytes = merged
          }
          first = at
          const frames = duration(bytes)
          if (sample + frames > target) packets.push({ sample, bytes, frames })
          sample += frames
        }
        if (first < at) {
          if (held.length + at - first > 65536) throw new UnsupportedAudio()
          const next = new Uint8Array(held.length + at - first)
          next.set(held)
          next.set(page.body.subarray(first), held.length)
          held = next
        }
        const end = page.granule - delay
        finished = !!(page.flags & 4)
        if (finished) {
          if (
            held.length ||
            end < before ||
            end > sample ||
            (source.samples !== undefined && source.samples !== end)
          )
            throw new UnsupportedAudio()
          source.samples = end
        } else if (sample !== before && end !== sample) throw new UnsupportedAudio()
      }
      return packets[index++]!
    },
  }
  if (exactLength && seekableBytes) {
    source.samples = (await ending(cursor, seekableBytes, head.serial)) - delay
    if (!Number.isSafeInteger(source.samples) || source.samples < 1) throw new UnsupportedAudio()
  }
  const point = priorAnchor(anchors, target)
  if (point) {
    sample = point.sample
    cursor.seek(point.offset)
    sequence = -1
  }
  return source
}
