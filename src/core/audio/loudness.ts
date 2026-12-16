/** The same 120 short windows for full or streamed PCM. Window starts and
 * subsampling phases are absolute, even when packets split a window. */
export function createPlaybackMeter(length: number, sampleRate: number) {
  if (
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0
  )
    throw new RangeError('音频采样数据无效')
  const width = Math.min(length, Math.max(1, Math.round(sampleRate * 0.1)))
  const count = Math.min(120, Math.ceil(length / width))
  const stride = Math.max(1, Math.floor(width / 512))
  const starts = Array.from({ length: count }, (_, i) =>
    Math.round((i * (length - width)) / Math.max(1, count - 1)),
  )
  const powers = new Float64Array(count)
  const sizes = new Uint32Array(count)
  let first = 0
  function push(channels: readonly Float32Array[], offset: number): void {
    const end = offset + (channels[0]?.length ?? 0)
    while (first < count && starts[first]! + width <= offset) first++
    for (let i = first; i < count && starts[i]! < end; i++) {
      const start = starts[i]!
      const from = Math.max(0, Math.ceil((offset - start) / stride)) * stride + start - offset
      for (const channel of channels) {
        const until = Math.min(channel.length, start + width - offset)
        for (let j = from; j < until; j += stride) {
          powers[i] = powers[i]! + channel[j]! ** 2
          sizes[i] = sizes[i]! + 1
        }
      }
    }
  }
  function finish(): number | null {
    const energies = Array.from(powers, (power, i) => power / sizes[i]!).filter(
      (mean) => Number.isFinite(mean) && mean > 1e-7,
    )
    return gatedGain(energies)
  }
  return { push, finish }
}

/** Ignore silence and windows more than 10 dB below the initial mean. */
function gatedGain(energies: number[]): number | null {
  if (!energies.length) return null
  const gate = energies.reduce((sum, power) => sum + power, 0) / energies.length / 10
  const audible = energies.filter((power) => power >= gate)
  const rms = Math.sqrt(audible.reduce((sum, power) => sum + power, 0) / audible.length)
  return Math.min(1, 0.126 / rms)
}

export function measurePlaybackGain(
  channels: readonly Float32Array[],
  sampleRate: number,
): number | null {
  const length = channels[0]?.length ?? 0
  if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null
  const meter = createPlaybackMeter(length, sampleRate)
  meter.push(channels, 0)
  return meter.finish()
}
