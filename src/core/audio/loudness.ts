/** Estimate programme level from at most 120 short windows. Ignore silence and
 * windows more than 10 dB below the initial mean to keep long intros from dominating. */
export function measurePlaybackGain(
  channels: readonly Float32Array[],
  sampleRate: number,
): number | null {
  const length = channels[0]?.length ?? 0
  if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null
  const width = Math.min(length, Math.max(1, Math.round(sampleRate * 0.1)))
  const count = Math.min(120, Math.ceil(length / width))
  const energies: number[] = []
  for (let i = 0; i < count; i++) {
    const start = Math.round((i * (length - width)) / Math.max(1, count - 1))
    let power = 0
    let samples = 0
    for (const channel of channels) {
      const stride = Math.max(1, Math.floor(width / 512))
      for (let j = start; j < Math.min(channel.length, start + width); j += stride) {
        power += channel[j]! ** 2
        samples++
      }
    }
    const mean = power / samples
    if (Number.isFinite(mean) && mean > 1e-7) energies.push(mean)
  }
  if (!energies.length) return null
  const gate = energies.reduce((sum, power) => sum + power, 0) / energies.length / 10
  const audible = energies.filter((power) => power >= gate)
  const rms = Math.sqrt(audible.reduce((sum, power) => sum + power, 0) / audible.length)
  return Math.min(1, 0.126 / rms)
}
