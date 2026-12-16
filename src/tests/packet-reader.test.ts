import { describe, it, expect } from 'vitest'
import {
  AudioCursor,
  openPackets,
  UnsupportedAudio,
  type AudioAnchor,
} from '../core/audio/packet-reader'

function bytes(...parts: (string | number | number[] | Uint8Array)[]) {
  return new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'number'
        ? [part]
        : typeof part === 'string'
          ? [...part].map((c) => c.charCodeAt(0))
          : Array.from(part),
    ),
  )
}
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le = (n: number) => u32(n).reverse()
const reader =
  (data: Uint8Array, step = 5) =>
  async (at: number) =>
    data.slice(at, at + step)

function flac() {
  const info = new Uint8Array(42)
  info.set(bytes('fLaC', 128, 0, 0, 34, 0, 192, 0, 192))
  info.set(bytes(11, 184, 0, 240, u32(576)), 18)
  const frames = Array.from({ length: 3 }, (_, i) => {
    const data = bytes(255, 248, 16, 8, i)
    let crc = 0
    for (const b of data) {
      crc ^= b
      for (let j = 0; j < 8; j++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255
    }
    return bytes(data, crc, new Uint8Array(18).fill(i))
  })
  return bytes(info, ...frames)
}

function m4a() {
  function box(kind: string, ...parts: Parameters<typeof bytes>) {
    const body = bytes(...parts)
    return bytes(u32(body.length + 8), kind, body)
  }
  const zero = u32(0),
    one = u32(1)
  const ftyp = box('ftyp', 'M4A ', zero, 'isom')
  const start = ftyp.length + 8
  const mdat = box('mdat', 11, 12, 13, 21, 22, 23, 31, 32)
  const desc = bytes(5, 2, 0x12, 0x10)
  const decoder = bytes(4, 13 + desc.length, 0x40, 0x15, new Uint8Array(11), desc)
  const esds = box('esds', zero, 3, 3 + decoder.length, 0, 1, 0, decoder)
  const entry = box('mp4a', new Uint8Array(28), esds)
  const stbl = box(
    'stbl',
    box('stsd', zero, one, entry),
    box('stts', zero, u32(2), u32(2), u32(1024), one, u32(512)),
    box('stsc', zero, u32(2), one, u32(2), one, u32(2), one, one),
    box('stsz', zero, zero, u32(3), u32(3), u32(3), u32(2)),
    box('stco', zero, u32(2), u32(start), u32(start + 6)),
  )
  const mdia = box(
    'mdia',
    box('mdhd', zero, zero, zero, u32(44100), u32(2560)),
    box('hdlr', zero, zero, 'soun'),
    box('minf', stbl),
  )
  const edits = box('edts', box('elst', zero, one, u32(35), u32(1024), u32(65536)))
  const moov = box('moov', box('trak', edits, mdia))
  return bytes(ftyp, mdat, moov)
}

function opus() {
  function page(seq: number, flags: number, granule: number, ...packets: Uint8Array[]) {
    const data = bytes(
      'OggS',
      0,
      flags,
      le(granule),
      le(0),
      le(73),
      le(seq),
      le(0),
      packets.length,
      packets.map((p) => p.length),
      ...packets,
    )
    let crc = 0
    for (const b of data) {
      crc ^= b << 24
      for (let j = 0; j < 8; j++) crc = (crc << 1) ^ (crc >>> 31 ? 0x04c11db7 : 0)
    }
    data.set(le(crc), 22)
    return data
  }
  return bytes(
    page(0, 2, 0, bytes('OpusHead', 1, 2, 56, 1, le(48000), 0, 0, 0)),
    page(1, 0, 0, bytes('OpusTags', le(0), le(0))),
    page(2, 4, 1896, bytes(248, 1, 2), bytes(248, 3, 4)),
  )
}

describe('incremental audio packet boundaries', () => {
  it('skips ID3 and Info, then counts encoder delay, decoder delay and end padding exactly once', async () => {
    const tag = bytes('ID3', 4, 0, 0, 0, 0, 0, 3, 'tag')
    const frame = new Uint8Array(417)
    frame.set([255, 251, 144, 0])
    const meta = frame.slice()
    meta.set(bytes('Info', u32(1), u32(3), 'LAME'), 36)
    meta.set([36, 3, 32], 69)
    const data = bytes(tag, meta, frame, frame, frame)
    const anchors: AudioAnchor[] = []
    const source = await openPackets(reader(data, 7), 0, anchors)
    expect(source.config).toEqual({ codec: 'mp3', numberOfChannels: 2, sampleRate: 44100 })
    expect(source.samples).toBe(2080)
    expect((await source.next())?.sample).toBe(-1105)
    expect((await source.next())?.sample).toBe(47)
    expect((await source.next())?.sample).toBe(1199)
    expect(await source.next()).toBeNull()
    expect(anchors).toEqual([{ sample: -1105, offset: 430 }])
  })
  it('keeps AAC-LC ADTS frame headers and refuses a changed rate mid-stream', async () => {
    const frame = bytes(255, 241, 80, 128, 1, 127, 252, 1, 2, 3, 4)
    const next = frame.slice()
    next[2] = 76
    const source = await openPackets(reader(bytes(frame, frame, next), 2), 0, [])
    expect(source.config).toEqual({ codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: 44100 })
    expect(await source.next()).toEqual({ bytes: frame, sample: 0, frames: 1024 })
    expect((await source.next())?.sample).toBe(1024)
    await expect(source.next()).rejects.toBeInstanceOf(UnsupportedAudio)
  })
  it('seeks directly inside WAV with odd padding and handles a split final frame', async () => {
    const data = bytes(
      'RIFF',
      le(166),
      'WAVE',
      'JUNK',
      le(1),
      99,
      0,
      'fmt ',
      le(16),
      1,
      0,
      1,
      0,
      le(48000),
      le(96000),
      2,
      0,
      16,
      0,
      'data',
      le(120),
      new Uint8Array(120).fill(13),
    )
    const stream = await openPackets(reader(data, 1), 0.001, [])
    expect(stream.config).toEqual({ codec: 'pcm-s16', numberOfChannels: 1, sampleRate: 48000 })
    expect(stream.samples).toBe(60)
    expect(await stream.next()).toMatchObject({ frames: 12, sample: 48 })
    expect(await stream.next()).toBeNull()
  })
  it('checks FLAC header CRCs, preserves STREAMINFO and resumes from exact sample anchors', async () => {
    const data = flac()
    const source = await openPackets(reader(data, 3), 0.005, [])
    expect(source.config).toMatchObject({ codec: 'flac', numberOfChannels: 1, sampleRate: 48000 })
    expect(source.config.description?.length).toBe(42)
    expect(source.samples).toBe(576)
    expect((await source.next())?.sample).toBe(192)
    expect((await source.next())?.bytes.length).toBe(24)
    expect(await source.next()).toBeNull()
    const resumed = await openPackets(reader(data), 0.009, [{ sample: 384, offset: 90 }])
    expect((await resumed.next())?.sample).toBe(384)
    data[47] = data[47]! ^ 1
    const corrupted = await openPackets(reader(data), 0, [])
    await expect(corrupted.next()).rejects.toBeInstanceOf(UnsupportedAudio)
  })
  it('reads a trailing MP4 sample table, edit list, chunk changes and last short access unit', async () => {
    const data = m4a()
    const source = await openPackets(reader(data, 4), 0, [], data.length)
    expect(source.config).toEqual({
      codec: 'mp4a.40.2',
      sampleRate: 44100,
      numberOfChannels: 2,
      description: bytes(18, 16),
    })
    expect(source.samples).toBe(1536)
    expect(await source.next()).toMatchObject({ sample: -1024, bytes: bytes(11, 12, 13) })
    expect(await source.next()).toMatchObject({ sample: 0, bytes: bytes(21, 22, 23) })
    expect(await source.next()).toMatchObject({ sample: 1024, bytes: bytes(31, 32) })
    expect(await source.next()).toBeNull()
    data.set(u32(0x7fffffff), 0)
    await expect(openPackets(reader(data), 0, [], data.length)).rejects.toBeInstanceOf(
      UnsupportedAudio,
    )
  })
  it('honors Ogg granule end trim and Opus pre-skip even without a known file length', async () => {
    const data = opus()
    const source = await openPackets(reader(data, 7), 0, [])
    expect(source.config).toMatchObject({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    expect(source.samples).toBeUndefined()
    expect(await source.next()).toMatchObject({ sample: -312, frames: 960 })
    expect(source.samples).toBe(1584)
    expect(await source.next()).toMatchObject({ sample: 648, frames: 960 })
    expect(await source.next()).toBeNull()
    const exact = await openPackets(reader(data), 0, [], data.length, true)
    expect(exact.samples).toBe(1584)
    data[data.length - 1] = 19
    const corrupt = await openPackets(reader(data), 0, [])
    await expect(corrupt.next()).rejects.toBeInstanceOf(UnsupportedAudio)
  })
  it('bounds invalid reads and rejects partial data instead of infinite input requests', async () => {
    const cursor = new AudioCursor(reader(bytes(0, 1, 2, 3, 4), 2))
    expect(await cursor.take(3)).toEqual(bytes(0, 1, 2))
    await expect(cursor.take(3)).rejects.toBeInstanceOf(UnsupportedAudio)
    expect(() => cursor.seek(-1)).toThrow(UnsupportedAudio)
    await expect(cursor.ensure(512 * 1024 + 1)).rejects.toBeInstanceOf(UnsupportedAudio)
    await expect(openPackets(reader(bytes('RIFF', 'bad')), 0, [])).rejects.toBeInstanceOf(
      UnsupportedAudio,
    )
  })
})
