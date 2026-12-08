import { describe, expect, it } from 'vitest'
import { matchWaveform } from '../core/audio/waveform-alignment'

describe('PCM alignment', () => {
  it.each([44100, 48000, 96000])(
    'recovers stereo frame offsets at %i Hz, including the buffer edges',
    (rate) => {
      let seed = 2026
      const noise = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        return seed / 2 ** 32 - 0.5
      }
      const left = Float32Array.from({ length: rate }, noise)
      const right = Float32Array.from(left, noise)
      for (const end of [1031, 18479, rate]) {
        const probe = Float32Array.from(
          { length: 1031 },
          (_, i) => (left[end - 1031 + i]! + right[end - 1031 + i]!) / 2,
        )
        expect(matchWaveform(left, right, rate, probe, end - 621)).toBe(end)
      }
    },
  )

  it('leaves silence, repeated tones and short buffers on native playback', () => {
    const tone = Float32Array.from({ length: 8000 }, (_, i) => Math.sin((i * Math.PI) / 16))
    expect(matchWaveform(tone, null, 8000, tone.slice(2000, 3024), 3000)).toBeNull()
    expect(matchWaveform(tone, null, 8000, new Float32Array(1024), 3000)).toBeNull()
    expect(matchWaveform(tone.subarray(0, 4), null, 8000, tone.slice(0, 512), 400)).toBeNull()
  })
})
