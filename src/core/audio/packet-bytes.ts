/** Byte ranges and sample positions are absolute. One compressed packet and the
 * next input block are enough even when a header straddles a network boundary. */
export type ReadBytes = (offset: number) => Promise<Uint8Array<ArrayBuffer>>
export type AudioAnchor = { offset: number; sample: number }
export type PacketConfig = {
  codec: string
  numberOfChannels: number
  sampleRate: number
  description?: Uint8Array<ArrayBuffer>
}
export type AudioPacket = { bytes: Uint8Array<ArrayBuffer>; sample: number; frames: number }
export interface PacketSource {
  config: PacketConfig
  /** Actual decoded length after container padding, if known. */
  samples?: number
  next(): Promise<AudioPacket | null>
}

export class UnsupportedAudio extends Error {}
export const MAX_PACKET_BYTES = 512 * 1024
export const AAC_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000,
]

export function fourCC(bytes: Uint8Array, at = 0): string {
  return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!)
}

export function unsigned(bytes: Uint8Array, at: number, count: number, little = false): number {
  let value = 0
  for (let i = 0; i < count; i++) value = value * 256 + bytes[at + (little ? count - i - 1 : i)]!
  return value
}

export class AudioCursor {
  private block: Uint8Array<ArrayBuffer> = new Uint8Array()
  private index = 0
  private readonly read: ReadBytes
  position = 0
  ended = false

  constructor(read: ReadBytes) {
    this.read = read
  }
  get bytes(): Uint8Array<ArrayBuffer> {
    return this.block.subarray(this.index)
  }
  seek(position: number): void {
    if (!Number.isSafeInteger(position) || position < 0) throw new UnsupportedAudio()
    const index = this.index + position - this.position
    if (index < 0 || index > this.block.length) {
      this.block = new Uint8Array()
      this.index = 0
      this.ended = false
    } else this.index = index
    this.position = position
  }
  skip(length: number): void {
    this.seek(this.position + length)
  }
  async ensure(length: number): Promise<boolean> {
    if (length > MAX_PACKET_BYTES || !Number.isSafeInteger(length) || length < 0)
      throw new UnsupportedAudio()
    let available = this.block.length - this.index
    if (available >= length) return true
    if (this.ended) return false
    const parts = available ? [this.bytes] : []
    while (available < length) {
      const part = await this.read(this.position + available)
      if (!part.length) {
        this.ended = true
        break
      }
      available += part.length
      parts.push(part)
    }
    if (parts.length === 1) this.block = parts[0]!
    else {
      this.block = new Uint8Array(available)
      let start = 0
      for (const part of parts) {
        this.block.set(part, start)
        start += part.length
      }
    }
    this.index = 0
    return available >= length
  }
  async take(length: number): Promise<Uint8Array<ArrayBuffer>> {
    if (!(await this.ensure(length))) throw new UnsupportedAudio()
    const data = this.bytes.subarray(0, length)
    this.skip(length)
    return data
  }
}

/** Keep sparse anchors in sample order even after a backwards seek. */
function upperBound(anchors: AudioAnchor[], sample: number): number {
  let lo = 0,
    hi = anchors.length
  while (lo < hi) {
    const k = (lo + hi) >>> 1
    if (anchors[k]!.sample <= sample) lo = k + 1
    else hi = k
  }
  return lo
}
export function priorAnchor(anchors: AudioAnchor[], sample: number): AudioAnchor | undefined {
  return anchors[upperBound(anchors, sample) - 1]
}
export function rememberAnchor(
  anchors: AudioAnchor[],
  sample: number,
  offset: number,
  rate: number,
): void {
  if (anchors.length >= 4096) return
  const i = upperBound(anchors, sample)
  if (i > 0 && sample - anchors[i - 1]!.sample < rate) return
  if (i < anchors.length && anchors[i]!.sample - sample < rate / 2) return
  anchors.splice(i, 0, { sample, offset })
}
