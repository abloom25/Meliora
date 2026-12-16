import {
  AudioCursor,
  UnsupportedAudio,
  MAX_PACKET_BYTES,
  unsigned,
  priorAnchor,
  rememberAnchor,
  type AudioAnchor,
  type PacketSource,
} from './packet-bytes'

function flacHeader(
  bytes: Uint8Array,
  at: number,
): { frames: number; number: number; variable: boolean } | null {
  if (bytes[at] !== 255 || (bytes[at + 1]! & 254) !== 248 || bytes[at + 3]! & 1) return null
  const block = bytes[at + 2]! >> 4
  const rate = bytes[at + 2]! & 15
  if (block === 0 || rate === 15 || bytes[at + 3]! >> 4 > 10) return null
  let i = at + 4
  const first = bytes[i++]!
  const size = first < 128 ? 1 : Math.clz32((~first & 255) << 24)
  if (first === undefined || (first >= 128 && size < 2) || size > 7) return null
  let number = size === 1 ? first : first & (127 >> size)
  for (let j = 1; j < size; j++) {
    if ((bytes[i]! & 192) !== 128) return null
    number = number * 64 + (bytes[i++]! & 63)
  }
  const frames =
    block === 1
      ? 192
      : block < 6
        ? 576 << (block - 2)
        : block < 8
          ? unsigned(bytes, i, block - 5) + 1
          : 256 << (block - 8)
  if (block === 6 || block === 7) i += block - 5
  if (rate >= 12) i += rate === 12 ? 1 : 2
  if (i >= bytes.length || frames > 65535) return null
  let crc = 0
  for (let p = at; p < i; p++) {
    crc ^= bytes[p]!
    for (let b = 0; b < 8; b++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255
  }
  return crc === bytes[i] ? { frames, number, variable: !!(bytes[at + 1]! & 1) } : null
}

async function flacPacket(
  cursor: AudioCursor,
  blockSize: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; frames: number; sample: number } | null> {
  await cursor.ensure(16)
  if (!cursor.bytes.length) return null
  const first = flacHeader(cursor.bytes, 0)
  if (!first) throw new UnsupportedAudio()
  const sample = frameSample(first, blockSize)
  const expected = first.number + (first.variable ? first.frames : 1)
  let scan = 6
  for (;;) {
    const bytes = cursor.bytes
    const end = cursor.ended ? bytes.length - 5 : bytes.length - 15
    for (; scan < end; scan++) {
      if (bytes[scan] !== 255) continue
      const next = flacHeader(bytes, scan)
      if (next && next.variable === first.variable && next.number === expected)
        return { bytes: await cursor.take(scan), frames: first.frames, sample }
    }
    if (cursor.ended)
      return { bytes: await cursor.take(bytes.length), frames: first.frames, sample }
    if (bytes.length >= MAX_PACKET_BYTES) throw new UnsupportedAudio()
    await cursor.ensure(Math.min(MAX_PACKET_BYTES, Math.max(bytes.length * 2, 4096)))
  }
}

function frameSample(
  header: NonNullable<ReturnType<typeof flacHeader>>,
  blockSize: number,
): number {
  return header.variable ? header.number : header.number * blockSize
}

/** Interpolate between verified byte/sample pairs, then check both frame
 * numbers and the header CRCs. If any probe fails, scan from the last known
 * good anchor. No estimated timestamp is ever passed to the decoder. */
async function locate(
  cursor: AudioCursor,
  low: AudioAnchor,
  high: AudioAnchor,
  target: number,
  rate: number,
  blockSize: number,
) {
  for (
    let i = 0;
    i < 5 && target - low.sample > rate * 3 && high.offset - low.offset > 65536;
    i++
  ) {
    const ratio = (target - low.sample) / (high.sample - low.sample)
    if (!(ratio > 0 && ratio <= 1)) break
    const at = low.offset + Math.floor(ratio * (high.offset - low.offset)) - 32768
    if (at <= low.offset) break
    cursor.seek(at)
    await cursor.ensure(Math.min(131072, high.offset - at + 16))
    const bytes = cursor.bytes
    let found = false
    for (let j = 0; j < bytes.length - 16; j++) {
      if (bytes[j] !== 255) continue
      const header = flacHeader(bytes, j)
      if (!header) continue
      const sample = frameSample(header, blockSize)
      if (sample <= low.sample || sample >= high.sample || at + j >= high.offset) continue
      const next = sample + header.frames
      if (next > high.sample) continue
      let confirmed = next === high.sample
      for (let k = j + 6; !confirmed && k < bytes.length - 5; k++) {
        if (bytes[k] !== 255) continue
        const check = flacHeader(bytes, k)
        if (check && header.variable === check.variable && frameSample(check, blockSize) === next)
          confirmed = true
      }
      if (!confirmed) break
      if (sample > target) high = { sample, offset: at + j }
      else low = { sample, offset: at + j }
      found = true
      break
    }
    if (!found) break
  }
  return low
}

export async function flacSource(
  cursor: AudioCursor,
  startSeconds: number,
  anchors: AudioAnchor[],
  seekableBytes?: number,
): Promise<PacketSource> {
  const info = (await cursor.take(42)).slice()
  if (info[4]! & 127 || unsigned(info, 5, 3) !== 34) throw new UnsupportedAudio()
  const sampleRate = unsigned(info, 18, 3) >> 4
  const numberOfChannels = ((info[20]! >> 1) & 7) + 1
  const samples = (info[21]! & 15) * 2 ** 32 + unsigned(info, 22, 4) || undefined
  const blockSize = unsigned(info, 10, 2)
  if (sampleRate < 8000 || sampleRate > 192000 || numberOfChannels > 2 || blockSize < 16)
    throw new UnsupportedAudio()
  const target = Math.floor(startSeconds * sampleRate)
  let last = !!(info[4]! & 128)
  info[4] = 128
  let point: AudioAnchor | undefined
  for (let i = 0; !last; i++) {
    if (i >= 512) throw new UnsupportedAudio()
    const head = await cursor.take(4)
    last = !!(head[0]! & 128)
    const bytes = unsigned(head, 1, 3)
    if ((head[0]! & 127) === 3 && target && bytes <= 18 * 8192 && bytes % 18 === 0) {
      const table = await cursor.take(bytes)
      for (let j = 0; j < bytes; j += 18) {
        const sample = unsigned(table, j, 8)
        const offset = unsigned(table, j + 8, 8)
        if (sample > target) break
        if (Number.isSafeInteger(offset) && offset < (seekableBytes ?? 512 * 1024 * 1024))
          point = { sample, offset }
      }
    } else cursor.skip(bytes)
  }
  const origin = cursor.position
  let start = priorAnchor(anchors, target) ?? { offset: origin, sample: 0 }
  if (
    point &&
    point.sample > start.sample &&
    origin + point.offset < (seekableBytes ?? 512 * 1024 * 1024)
  ) {
    cursor.seek(origin + point.offset)
    await cursor.ensure(16)
    const header = flacHeader(cursor.bytes, 0)
    if (header && frameSample(header, blockSize) === point.sample)
      start = { offset: cursor.position, sample: point.sample }
  }
  if (seekableBytes && samples)
    start = await locate(
      cursor,
      start,
      { offset: seekableBytes, sample: samples },
      target,
      sampleRate,
      blockSize,
    )
  if (cursor.position !== start.offset) cursor.seek(start.offset)
  let sample = start.sample
  return {
    config: { codec: 'flac', sampleRate, numberOfChannels, description: info },
    samples,
    async next() {
      while (!samples || sample < samples) {
        const offset = cursor.position
        const packet = await flacPacket(cursor, blockSize)
        if (!packet) return null
        if (packet.sample !== sample || (samples && sample + packet.frames > samples))
          throw new UnsupportedAudio()
        rememberAnchor(anchors, sample, offset, sampleRate)
        const at = sample
        sample += packet.frames
        if (sample > target) return { sample: at, bytes: packet.bytes, frames: packet.frames }
      }
      return null
    },
  }
}
