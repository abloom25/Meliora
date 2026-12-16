const RADIUS = 16
const TAPS = RADIUS * 2
const PHASES = 512
export const PCM_BLOCK_FRAMES = 16384

/** Windowed-sinc polyphase filter. The passband follows the lower Nyquist
 * frequency. All phase calculations use the absolute output sample number. */
function kernel(inputRate: number, outputRate: number): Float32Array {
  const table = new Float32Array(PHASES * TAPS)
  const cutoff = Math.min(1, outputRate / inputRate) * 0.94
  for (let phase = 0; phase < PHASES; phase++) {
    let sum = 0
    for (let k = 0; k < TAPS; k++) {
      const x = k - RADIUS + 1 - phase / PHASES
      const sinc = x === 0 ? cutoff : Math.sin(Math.PI * x * cutoff) / (Math.PI * x)
      const window =
        0.42 + 0.5 * Math.cos((Math.PI * x) / RADIUS) + 0.08 * Math.cos((2 * Math.PI * x) / RADIUS)
      table[phase * TAPS + k] = sinc * window
      sum += sinc * window
    }
    for (let k = 0; k < TAPS; k++) table[phase * TAPS + k] = table[phase * TAPS + k]! / sum
  }
  return table
}

/** Planar mono or stereo in, interleaved stereo out. Buffers passed to the
 * sink are borrowed until it returns. Never reset phase at a packet boundary. */
export function createStereoResampler(
  inputRate: number,
  outputRate: number,
  firstOutput: number,
  sink: (stereo: Float32Array<ArrayBuffer>, offset: number) => void,
) {
  if (
    ![inputRate, outputRate].every((n) => Number.isInteger(n) && n >= 8000 && n <= 192000) ||
    !Number.isSafeInteger(firstOutput) ||
    firstOutput < 0
  )
    throw new RangeError('音频采样率无效')
  const table = inputRate === outputRate ? null : kernel(inputRate, outputRate)
  const left = new Float32Array(PCM_BLOCK_FRAMES + TAPS)
  const right = new Float32Array(PCM_BLOCK_FRAMES + TAPS)
  const output = new Float32Array(2 * PCM_BLOCK_FRAMES)
  let next = firstOutput
  let previousEnd: number | null = null
  let filled = 0
  function publish(): void {
    if (!filled) return
    sink(output.subarray(0, 2 * filled), next - filled)
    filled = 0
  }
  function add(l: number, r: number): void {
    output[2 * filled] = l
    output[2 * filled + 1] = r
    next++
    if (++filled === PCM_BLOCK_FRAMES) publish()
  }
  function convert(start: number, end: number, drain: boolean): void {
    if (!table) return
    const limit = drain ? Math.round((end * outputRate) / inputRate) : Infinity
    while (next < limit) {
      const numerator = next * inputRate
      const center = Math.floor(numerator / outputRate)
      if (!drain && center + RADIUS >= end) break
      const from = center - RADIUS + 1 - start + TAPS
      if (from < 0) throw new Error('解码数据不连续')
      const base = TAPS * Math.floor(((numerator % outputRate) * PHASES) / outputRate)
      let l = 0
      let r = 0
      for (let k = 0; k < TAPS; k++) {
        const c = table[base + k]!
        l += c * left[from + k]!
        r += c * right[from + k]!
      }
      add(l, r)
    }
  }
  return {
    push(l: Float32Array, r: Float32Array, start: number): void {
      if (
        l.length !== r.length ||
        l.length > PCM_BLOCK_FRAMES ||
        start < 0 ||
        (previousEnd !== null && start !== previousEnd)
      )
        throw new Error('解码数据不连续')
      if (!l.length) return
      const end = start + l.length
      if (!table) {
        if (next < start) throw new Error('解码数据不连续')
        for (let i = Math.max(0, next - start); i < l.length; i++) add(l[i]!, r[i]!)
      } else {
        left.set(l, TAPS)
        right.set(r, TAPS)
        convert(start, end, false)
        left.copyWithin(0, l.length, l.length + TAPS)
        right.copyWithin(0, r.length, r.length + TAPS)
      }
      previousEnd = end
      publish()
    },
    finish(): void {
      if (previousEnd === null) return
      left.fill(0, TAPS, TAPS * 2)
      right.fill(0, TAPS, TAPS * 2)
      convert(previousEnd, previousEnd, true)
      publish()
    },
    get nextFrame(): number {
      return next
    },
  }
}
