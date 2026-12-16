import { describe, it, expect } from 'vitest'
import {
  appendStreamRows,
  planStreamRange,
  streamCheckpoint,
} from '../core/analysis/stream-analysis'
import {
  createBasicStream,
  createBeatTimelineBuilder,
  createBeatTimelineBuffer,
} from '../core/analysis/beat-timeline'
import { validPersistentCheckpoint } from '../core/analysis/beat-result-cache'
import { combineMixEdges, createMixEdges } from '../core/analysis/stream-edges'
import { createStereoResampler, PCM_BLOCK_FRAMES } from '../core/audio/resample'
import { createPlaybackMeter, measurePlaybackGain } from '../core/audio/loudness'

describe('progressive analysis', () => {
  it('keeps independent coverage islands and never overwrites a shared interpolation sample', () => {
    const initial = createBeatTimelineBuffer(30)
    const first = appendStreamRows(initial, 0, new Float32Array(121 * 5).fill(0.8))
    const last = appendStreamRows(first, 600, new Float32Array(241 * 5).fill(0.25))
    expect(planStreamRange(30, 1, 20, last)).toEqual({ firstTick: 120, targetTick: 600 })
    expect(planStreamRange(30, 16.001, 5, last)).toEqual({ firstTick: 960, targetTick: 1261 })
    expect(planStreamRange(30, 23, 23, last)).toEqual({ firstTick: 1380, targetTick: 1800 })
    const filled = appendStreamRows(last, 120, new Float32Array(481 * 5).fill(0.5))
    expect(filled.levels).toBe(initial.levels)
    expect(filled.completedRanges).toEqual([{ startSeconds: 0, endSeconds: 14 }])
    expect(filled.builtUntilSeconds).toBe(14)
    for (const values of [...filled.levels, filled.sustain]) {
      expect(values[120]).toBeCloseTo(0.8)
      expect(values[121]).toBe(0.5)
      expect(values[599]).toBe(0.5)
      expect(values[600]).toBe(0.25)
    }
    const saved = streamCheckpoint(filled, 'liora', 44100, 200)
    expect(saved.completedWindows).toEqual([0])
    expect(validPersistentCheckpoint(saved)).toBe(true)
  })
  it('supports a one-hour timeline without allocating a song-sized PCM buffer', () => {
    const timeline = createBeatTimelineBuffer(3600)
    const last = appendStreamRows(timeline, 215940, new Float32Array(61 * 5))
    expect(last.sustain.byteLength * 5).toBe(4320020)
    expect(last.builtUntilSeconds).toBe(0)
    expect(validPersistentCheckpoint(streamCheckpoint(last, 'basic', 48000, 1))).toBe(true)
  })
  it('rejects malformed patches before mutating displayed values', () => {
    const timeline = createBeatTimelineBuffer(1)
    for (const [start, v] of [
      [-1, new Float32Array(5)],
      [1.5, new Float32Array(5)],
      [0, new Float32Array(3)],
      [0, new Float32Array(10).fill(NaN)],
      [60, new Float32Array(10)],
    ] as const)
      expect(() => appendStreamRows(timeline, start, v)).toThrow('数据无效')
    expect(timeline.levels[0].some(Boolean)).toBe(false)
  })
  it.each([44100, 48000])(
    'uses the same centered FFT and envelope for partial stereo at %i Hz',
    (rate) => {
      const n = rate * 2 + 347
      const left = Float32Array.from(
        { length: n },
        (_, i) => Math.sin((2 * Math.PI * 220 * i) / rate) * (i % 13000 < 2000 ? 0.7 : 0.03),
      )
      const right = left.map((v, i) => v + (i % 18000 < 11 ? 0.1 : 0))
      const reference = createBeatTimelineBuilder([left, right], rate)
      reference.process(9999)
      const { levels, sustain } = reference.finish()
      const frames = [...levels, sustain]
      let index = 0
      let error = 0
      const basic = createBasicStream(rate, (row) => {
        for (let j = 0; j < 5; j++) error = Math.max(error, Math.abs(row[j]! - frames[j]![index]!))
        index++
      })
      const stereo = new Float32Array(2 * n)
      left.forEach((l, i) => {
        stereo[2 * i] = l
        stereo[2 * i + 1] = right[i]!
      })
      for (let i = 0; i < n; i += 187) basic.push(stereo.subarray(2 * i, 2 * (i + 187)))
      basic.finish()
      expect(index).toBe(sustain.length)
      expect(error).toBe(0)
    },
  )
  it('merges the real intro and outro only at verified boundaries', () => {
    const rate = 44100
    const head = createMixEdges(rate, true, false)
    const tail = createMixEdges(rate, false, true)
    const tone = new Float32Array(rate * 2).fill(0.45)
    const rest = new Float32Array(rate * 2)
    head.push(rest)
    for (let i = 0; i < 32; i++) {
      head.push(tone)
      tail.push(tone)
    }
    tail.push(rest)
    const intro = head.finish(false)
    expect(intro?.leading).toBeCloseTo(0.95, 3)
    expect(intro?.edgePower?.tail).toEqual([])
    const result = combineMixEdges(intro, tail.finish(true))
    expect(result?.trailing).toBeCloseTo(0.95, 3)
    expect(result?.leading).toBeCloseTo(0.95, 3)
    expect(result?.edgePower?.head).toHaveLength(140)
    expect(result?.edgePower?.tail).toHaveLength(140)
  })
  it('keeps programme-level sampling phases intact across small and overlapping windows', () => {
    const rate = 44100
    for (const n of [8, 4591, rate * 16 + 763]) {
      const left = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.13) * 0.7)
      const right = left.map((v) => v * 0.5)
      const meter = createPlaybackMeter(n, rate)
      for (let i = 0; i < n; i += 317)
        meter.push([left.subarray(i, i + 317), right.subarray(i, i + 317)], i)
      expect(meter.finish()).toBeCloseTo(measurePlaybackGain([left, right], rate)!, 12)
    }
  })
})

describe('sample clock across decoder boundaries', () => {
  function convert(input: number, output: number, chunk: number, frequency: number, start = 0) {
    const source = Float32Array.from({ length: input + 9 }, (_, i) =>
      Math.sin((i * 2 * Math.PI * frequency) / input),
    )
    const result = new Float32Array(Math.round((source.length * output) / input) - start)
    let count = 0
    const resampler = createStereoResampler(input, output, start, (samples, at) => {
      if (at !== start + count || samples.length > PCM_BLOCK_FRAMES * 2)
        throw new Error('block boundary')
      for (let i = 0; i < samples.length; i += 2) {
        if (samples[i] !== samples[i + 1]) throw new Error('mono expansion')
        result[count++] = samples[i]!
      }
    })
    const first = Math.max(0, Math.floor((start * input) / output) - 24)
    for (let i = first; i < source.length; i += chunk) {
      const part = source.subarray(i, i + chunk)
      resampler.push(part, part, i)
    }
    resampler.finish()
    expect(count).toBe(result.length)
    return result
  }
  it.each([
    [44100, 48000],
    [48000, 44100],
    [96000, 44100],
    [48000, 48000],
    [8000, 44100],
  ])('keeps %i to %i invariant under chunking and exact seeks', (a, b) => {
    const ref = convert(a, b, 16384, 300)
    const odd = convert(a, b, 113, 300)
    const resumed = convert(a, b, 769, 300, 12031)
    expect(ref.every((v, i) => v === odd[i])).toBe(true)
    expect(resumed.every((v, i) => v === ref[i + 12031])).toBe(true)
  })
  it('filters energy above the output Nyquist frequency without attenuating the midrange', () => {
    const rms = (x: Float32Array) =>
      Math.sqrt(x.subarray(50, -50).reduce((s, v) => s + v * v, 0) / (x.length - 100))
    expect(rms(convert(96000, 44100, 117, 40000))).toBeLessThan(0.002)
    expect(rms(convert(96000, 44100, 117, 1000))).toBeCloseTo(Math.SQRT1_2, 3)
  })
  it('rejects invalid rates and missing packets', () => {
    expect(() => createStereoResampler(0, 48000, 0, () => {})).toThrow()
    const c = createStereoResampler(44100, 48000, 0, () => {})
    const a = new Float32Array(50)
    c.push(a, a, 0)
    expect(() => c.push(a, a, 51)).toThrow('不连续')
    expect(() => c.push(a, a.subarray(1), 50)).toThrow('不连续')
  })
})
