/** Locate the last rendered sample in decoded PCM. Repeated passages cannot
 * establish the exact frame, so leave the current renderer in control. */
export function matchWaveform(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
  probe: Float32Array,
  expectedEnd: number,
): number | null {
  const radius = Math.ceil(sampleRate * 0.15)
  const first = Math.max(0, expectedEnd - probe.length - radius)
  const last = Math.min(left.length - probe.length, expectedEnd - probe.length + radius)
  if (last < first || !probe.length) return null

  const stride = 8
  const reference = new Float32Array(Math.ceil(probe.length / stride))
  let referencePower = 0
  for (let j = 0; j < reference.length; j++) {
    const sample = probe[j * stride]!
    reference[j] = sample
    referencePower += sample * sample
  }
  if (referencePower < 1e-10) return null

  // Adjacent windows share almost all their samples. Downmix the search
  // region once, and accumulate power separately for each stride phase.
  const count = last - first + 1
  const mono = new Float64Array(count + (reference.length - 1) * stride)
  const energy = new Float64Array(stride)
  const windowSize = reference.length * stride
  const secondChannel = right ?? left
  for (let i = 0; i < mono.length; i++) {
    const sample = left[first + i]! + secondChannel[first + i]!
    mono[i] = sample
    if (i < windowSize) energy[i % stride]! += sample * sample
  }
  const scores = new Float32Array(count)
  let best = 0
  let position = 0
  for (let i = 0; i < count; i++) {
    const phase = i % stride
    if (i >= stride) {
      const leaving = mono[i - stride]!
      const entering = mono[i + windowSize - stride]!
      energy[phase]! += entering * entering - leaving * leaving
    }
    const power = energy[phase]!
    if (power <= 0) continue
    let dot = 0
    for (let j = 0; j < reference.length; j++) dot += mono[i + j * stride]! * reference[j]!
    const score = dot / Math.sqrt(power * referencePower)
    scores[i] = score
    if (score > best) {
      best = score
      position = i
    }
  }
  if (best < 0.94) return null
  const separation = sampleRate * 0.006
  for (let i = 0; i < count; i++)
    if (Math.abs(i - position) > separation && scores[i]! > best - 0.004) return null
  return first + position + probe.length
}
