import {
  AudioCursor,
  UnsupportedAudio,
  AAC_RATES,
  fourCC,
  unsigned,
  priorAnchor,
  rememberAnchor,
  type AudioAnchor,
  type ReadBytes,
  type PacketConfig,
  type PacketSource,
} from './packet-bytes'
import { opusSource } from './opus-packets'
import { mp4Source } from './mp4-packets'
import { flacSource } from './flac-packets'

export {
  UnsupportedAudio,
  AudioCursor,
  fourCC,
  type AudioAnchor,
  type ReadBytes,
  type PacketConfig,
  type PacketSource,
  type AudioPacket,
} from './packet-bytes'

const MP3_HIGH = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MP3_LOW = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
type Header = { config: PacketConfig; length: number; frames: number; stride?: number }

function mpegHeader(data: Uint8Array): Header | null {
  if (data.length < 4 || data[0] !== 255 || (data[1]! & 0xe0) !== 0xe0) return null
  if ((data[1]! & 0xf6) === 0xf0 && data.length >= 7) {
    const sampleRate = AAC_RATES[(data[2]! >> 2) & 15]
    const numberOfChannels = ((data[2]! & 1) << 2) | (data[3]! >> 6)
    const length = ((data[3]! & 3) << 11) | (data[4]! << 3) | (data[5]! >> 5)
    if (
      !sampleRate ||
      !numberOfChannels ||
      numberOfChannels > 2 ||
      length < 8 ||
      data[6]! & 3 ||
      data[2]! >> 6 !== 1
    )
      return null
    return { config: { codec: 'mp4a.40.2', sampleRate, numberOfChannels }, length, frames: 1024 }
  }
  const version = (data[1]! >> 3) & 3
  if (version === 1 || ((data[1]! >> 1) & 3) !== 1) return null
  const base = [44100, 48000, 32000][(data[2]! >> 2) & 3]
  const bitrate = (version === 3 ? MP3_HIGH : MP3_LOW)[data[2]! >> 4]
  if (!base || !bitrate) return null
  const sampleRate = base / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const numberOfChannels = data[3]! >> 6 === 3 ? 1 : 2
  const frames = version === 3 ? 1152 : 576
  const stride = (frames * bitrate * 125) / sampleRate
  const length = Math.floor(stride) + ((data[2]! >> 1) & 1)
  return { config: { codec: 'mp3', sampleRate, numberOfChannels }, length, frames, stride }
}

// Xing/Info is a metadata frame. Delay and padding are packed as two 12-bit
// integers. Decoder priming shifts the start and end equally, not the length.
function xing(
  data: Uint8Array,
  header: Header,
): { delay: number; samples?: number; stride?: number } | null {
  const mono = header.config.numberOfChannels === 1
  let i = 4 + (header.frames === 1152 ? (mono ? 17 : 32) : mono ? 9 : 17)
  const tag = fourCC(data, i)
  if (!['Xing', 'Info'].includes(tag) || data.length < i + 8) return null
  const flags = unsigned(data, i + 4, 4)
  i += 8
  const count = flags & 1 ? unsigned(data, i, 4) : 0
  const size = flags & 2 ? unsigned(data, i + (flags & 1 ? 4 : 0), 4) : 0
  const stride =
    tag === 'Info' &&
    count > 0 &&
    header.stride &&
    Math.abs(size - data.length - count * header.stride) <= 2
      ? header.stride
      : undefined
  for (const [bit, bytes] of [
    [1, 4],
    [2, 4],
    [4, 100],
    [8, 4],
  ] as const)
    if (flags & bit) i += bytes
  let priming = 0
  let padding = 0
  if (i + 24 <= data.length && /^(LAME|Lavc|Lavf|GOGO)/.test(fourCC(data, i))) {
    priming = data[i + 21]! * 16 + (data[i + 22]! >> 4)
    padding = (data[i + 22]! & 15) * 256 + data[i + 23]!
  }
  const samples = count * header.frames - priming - padding
  return {
    delay: priming || padding ? priming + 529 : 0,
    samples: samples > 0 ? samples : undefined,
    stride,
  }
}

/** A constant-rate Info stream has predictable frame offsets. At 44.1 kHz
 * frames alternate padding, so confirm the boundary and the following frames. */
async function cbrAnchor(
  cursor: AudioCursor,
  target: number,
  delay: number,
  header: Header,
  stride: number,
): Promise<AudioAnchor | undefined> {
  const index = Math.floor((target - delay) / header.frames)
  if (index < 3) return
  const at = cursor.position + Math.floor(index * stride) - 2
  cursor.seek(at)
  await cursor.ensure(Math.ceil(3 * stride) + 8)
  const bytes = cursor.bytes
  for (let i = 0; i <= 4; i++) {
    let k = i
    for (let count = 0; count < 3; count++) {
      const frame = mpegHeader(bytes.subarray(k))
      if (
        !frame ||
        frame.stride !== stride ||
        frame.frames !== header.frames ||
        frame.config.sampleRate !== header.config.sampleRate ||
        frame.config.numberOfChannels !== header.config.numberOfChannels
      )
        break
      k += frame.length
      if (count === 2) return { sample: delay + index * header.frames, offset: at + i }
    }
  }
}

async function waveSource(cursor: AudioCursor, startSeconds: number): Promise<PacketSource> {
  cursor.skip(12)
  let config: PacketConfig | undefined
  let stride = 0
  for (let chunk = 0; chunk < 512; chunk++) {
    const head = await cursor.take(8)
    const size = unsigned(head, 4, 4, true)
    if (fourCC(head) === 'fmt ' && size >= 16 && size <= 256) {
      const fmt = await cursor.take(size)
      let tag = unsigned(fmt, 0, 2, true)
      const sampleRate = unsigned(fmt, 4, 4, true)
      const numberOfChannels = unsigned(fmt, 2, 2, true)
      const bits = unsigned(fmt, 14, 2, true)
      if (tag === 65534 && size >= 40) tag = unsigned(fmt, 24, 2, true)
      stride = unsigned(fmt, 12, 2, true)
      const codec =
        tag === 1 && [8, 16, 24, 32].includes(bits)
          ? bits === 8
            ? 'pcm-u8'
            : 'pcm-s' + bits
          : tag === 3 && bits === 32
            ? 'pcm-f32'
            : ''
      if (
        !codec ||
        stride !== (bits * numberOfChannels) / 8 ||
        numberOfChannels < 1 ||
        numberOfChannels > 2 ||
        sampleRate < 8000 ||
        sampleRate > 192000
      )
        throw new UnsupportedAudio()
      config = { codec, sampleRate, numberOfChannels }
      cursor.skip(size & 1)
    } else if (fourCC(head) === 'data' && config && stride) {
      const samples = Math.floor(size / stride)
      let offset = Math.min(samples, Math.floor(startSeconds * config.sampleRate))
      cursor.skip(offset * stride)
      return {
        config,
        samples,
        async next() {
          const frames = Math.min(4096, samples - offset)
          if (frames <= 0) return null
          const sample = offset
          const bytes = await cursor.take(frames * stride)
          offset += frames
          return { bytes, sample, frames }
        },
      }
    } else cursor.skip(size + (size & 1))
  }
  throw new UnsupportedAudio()
}

/** Seek with exact frame offsets accumulated on previous passes. For a cold
 * seek only scan compressed headers up to the decoder warm-up, never PCM. */
export async function openPackets(
  read: ReadBytes,
  startSeconds: number,
  anchors: AudioAnchor[],
  seekableBytes?: number,
  exactLength = false,
): Promise<PacketSource> {
  const cursor = new AudioCursor(read)
  for (let i = 0; i < 8; i++) {
    if (!(await cursor.ensure(12))) throw new UnsupportedAudio()
    const b = cursor.bytes
    if (fourCC(b).slice(0, 3) !== 'ID3') break
    const size = b.subarray(6, 10).reduce((n, v) => n * 128 + (v & 127), 0)
    cursor.skip(10 + size + (b[3] === 4 && b[5]! & 16 ? 10 : 0))
  }
  const kind = fourCC(cursor.bytes)
  if (kind === 'RIFF' && fourCC(cursor.bytes, 8) === 'WAVE') return waveSource(cursor, startSeconds)
  if (fourCC(cursor.bytes, 4) === 'ftyp' && cursor.position === 0)
    return mp4Source(cursor, startSeconds, seekableBytes)
  if (kind === 'OggS') return opusSource(cursor, startSeconds, anchors, seekableBytes, exactLength)
  if (kind === 'fLaC') return flacSource(cursor, startSeconds, anchors, seekableBytes)
  let samples: number | undefined
  let sample = 0
  let stride: number | undefined
  const first = mpegHeader(cursor.bytes)
  if (!first) throw new UnsupportedAudio()
  const config = first.config
  if (config.codec === 'mp3') {
    if (!(await cursor.ensure(first.length))) throw new UnsupportedAudio()
    const meta = xing(cursor.bytes.subarray(0, first.length), first)
    if (meta) {
      cursor.skip(first.length)
      sample = -meta.delay
      samples = meta.samples
      stride = meta.stride
    }
  }
  // MP3's bit reservoir and filter history need preceding packets on restart.
  const preroll = Math.round(config.sampleRate * 0.4)
  const target = Math.max(sample, Math.floor(startSeconds * config.sampleRate) - preroll)
  let prior = priorAnchor(anchors, target) ?? { sample, offset: cursor.position }
  if (
    stride &&
    seekableBytes &&
    samples &&
    target < samples &&
    target - prior.sample > 3 * config.sampleRate
  )
    prior = (await cbrAnchor(cursor, target, sample, first, stride)) ?? prior
  sample = prior.sample
  if (cursor.position !== prior.offset) cursor.seek(prior.offset)
  return {
    config,
    samples,
    async next() {
      while (samples === undefined || sample < samples) {
        const offset = cursor.position
        if (!(await cursor.ensure(7))) return null
        const header = mpegHeader(cursor.bytes)
        if (!header && ['TAG', 'APE', 'ID3'].includes(fourCC(cursor.bytes).slice(0, 3))) return null
        if (
          !header ||
          header.config.codec !== config.codec ||
          header.config.sampleRate !== config.sampleRate ||
          header.config.numberOfChannels !== config.numberOfChannels
        )
          throw new UnsupportedAudio()
        const packet = { bytes: await cursor.take(header.length), frames: header.frames }
        rememberAnchor(anchors, sample, offset, config.sampleRate)
        const at = sample
        sample += packet.frames
        if (sample > target) return { ...packet, sample: at }
      }
      return null
    },
  }
}
