import { describe, expect, it, vi } from 'vitest'
import { createBeatTimelineBuffer, createBeatTimelineBuilder } from '../core/analysis/beat-timeline'
import {
  createMixPlanner,
  equalPowerGains,
  measureMixSilence,
  planSmartMix,
} from '../core/audio/smart-mix'

function pulseTrack(duration: number, period: number, phase: number, energy = 0.2) {
  const timeline = createBeatTimelineBuffer(duration, 0.01)
  timeline.completedRanges = [{ startSeconds: 0, endSeconds: duration }]
  timeline.sustain.fill(energy)
  for (let beat = phase; beat < duration; beat += period)
    timeline.levels[1][Math.round(beat / timeline.stepSeconds)] = 1
  return { timeline }
}

describe('smart mix', () => {
  it('reuses the same cue across progress ticks and replans after a missed cue or changed input', () => {
    const compute = vi.fn(planSmartMix)
    const planner = createMixPlanner(compute)
    const from = {
      source: 'a',
      duration: 60,
      analysis: { ...pulseTrack(60, 0.5, 0.2), revision: 1 },
    }
    const to = { source: 'b', duration: 30, analysis: pulseTrack(30, 0.5, 0.2) }
    for (let t = 40; t < 55; t += 0.25) {
      expect(planner.select(from, to, t)).toEqual(
        planSmartMix(60, 30, from.analysis, to.analysis, t),
      )
    }
    expect(compute).toHaveBeenCalledTimes(1)
    const missed = compute.mock.results[0]!.value!.startAt + 0.12
    expect(planner.select(from, to, missed)).toEqual(
      planSmartMix(60, 30, from.analysis, to.analysis, missed),
    )
    expect(compute).toHaveBeenCalledTimes(2)
    planner.select(from, to, 40)
    planner.select({ ...from, analysis: { ...from.analysis, revision: 2 } }, to, 40)
    planner.select(from, { ...to, duration: 31 }, 40)
    planner.select(from, { ...to, source: 'c', duration: 31 }, 40)
    planner.reset()
    planner.select(from, to, 40)
    expect(compute).toHaveBeenCalledTimes(7)
  })

  it('chooses an aligned beat where the first incoming attack has less competing sound', () => {
    const tailTrack = pulseTrack(60, 0.5, 0.2)
    const headTrack = pulseTrack(30, 0.5, 0.2)
    const preferred = planSmartMix(60, 30, tailTrack, headTrack)!
    const tail = Array<number>(140).fill(0.08 ** 2)
    const head = Array<number>(140).fill(0.2 ** 2)
    const candidate = preferred.seconds - 0.5
    const index = Math.floor((candidate - 0.2) / 0.05)
    tail.fill(0.018 ** 2, index - 1, index + 2)
    const silence = { leading: 0, trailing: 0, edgePower: { step: 0.05 as const, tail, head } }
    const plan = planSmartMix(60, 30, { ...tailTrack, silence }, { ...headTrack, silence })!
    expect(plan.seconds).toBeCloseTo(candidate)
    expect(plan.startAt + plan.seconds).toBeCloseTo(60)
    expect((plan.startAt - preferred.startAt) / 0.5).toBeCloseTo(1)
  })
  it('places two analysed PCM drum tracks on the same beat at normal playback speed', () => {
    const sampleRate = 24000
    const duration = 16
    function analyseDrums(firstBeat: number) {
      const samples = Float32Array.from({ length: sampleRate * duration }, (_, i) => {
        const time = i / sampleRate - firstBeat
        if (time < 0) return 0
        const beat = time % 0.5
        return 0.2 * Math.exp(-beat * 35) * Math.sin(2 * Math.PI * 100 * beat)
      })
      const builder = createBeatTimelineBuilder([samples], sampleRate)
      builder.process(Math.ceil(duration * 60) + 1)
      return { timeline: builder.finish() }
    }
    const mix = planSmartMix(duration, duration, analyseDrums(0.36), analyseDrums(0.14))!
    const phase = mix.startAt + 0.14 - 0.36
    expect(mix.seconds).toBeGreaterThan(1.25)
    expect(Math.abs(phase - Math.round(phase / 0.5) * 0.5)).toBeLessThan(0.04)
  })

  it('aligns the incoming first beat to an outgoing beat at the original tempo', () => {
    const plan = planSmartMix(60, 30, pulseTrack(60, 0.5, 0.28), pulseTrack(30, 0.5, 0.12))!
    expect((plan.startAt + 0.12 - 0.28) / 0.5).toBeCloseTo(
      Math.round((plan.startAt + 0.12 - 0.28) / 0.5),
    )
    expect(plan.seconds).toBeGreaterThan(3)
    expect(plan.seconds + plan.startAt).toBeCloseTo(60)
    expect(plan.offset).toBe(0)
  })

  it('limits competing beats and short clips, and rejects unknown durations', () => {
    expect(planSmartMix(60, 30, pulseTrack(60, 0.5, 0), pulseTrack(30, 0.68, 0))!.seconds).toBe(1)
    const unavailable = { timeline: null }
    expect(planSmartMix(60, 4, unavailable, unavailable)!.seconds).toBe(1)
    expect(planSmartMix(Infinity, 30, unavailable, unavailable)).toBeNull()
    expect(planSmartMix(60, 0, unavailable, unavailable)).toBeNull()
    const partial = pulseTrack(60, 0.5, 0)
    partial.timeline.completedRanges = [{ startSeconds: 0, endSeconds: 12 }]
    expect(planSmartMix(60, 30, partial, pulseTrack(30, 0.5, 0))!.seconds).toBe(1.25)
  })

  it('uses the complete decoded outro despite container padding, but still rejects missing analysis', () => {
    const tail = pulseTrack(60, 0.5, 0.28)
    const head = pulseTrack(30, 0.5, 0.12)
    const padded = planSmartMix(60.075, 30.07, tail, head)!
    expect(padded.startAt).toBeCloseTo(planSmartMix(60, 30, tail, head)!.startAt)
    expect(padded.startAt + padded.seconds).toBeCloseTo(60.075)
    tail.timeline.completedRanges = [{ startSeconds: 0, endSeconds: 59.8 }]
    expect(planSmartMix(60.075, 30.07, tail, head)!.seconds).toBe(1.25)
  })

  it('overlaps a naturally fading tail without trimming it or treating a quiet master as a fade', () => {
    const samples = new Float32Array(12000).fill(0.16)
    for (let i = 7000; i < samples.length; i++) samples[i] = 0.16 * Math.exp(-(i - 7000) / 700)
    const silence = measureMixSilence([samples], 1000)
    expect(silence.fadeTail).toBeGreaterThan(3)
    const next = { timeline: null }
    const plan = planSmartMix(12, 30, { ...next, silence }, next)!
    expect(plan.seconds).toBeGreaterThan(2.5)
    expect(plan.startAt + plan.seconds).toBeCloseTo(12 - silence.trailing)
    expect(measureMixSilence([samples, new Float32Array(12000).fill(0.15)], 1000).fadeTail).toBe(0)
    expect(measureMixSilence([samples.fill(0.008)], 1000).fadeTail).toBe(0)
  })

  it('aligns supported beats despite a stray pickup, weak subdivisions and missing hits', () => {
    const head = pulseTrack(30, 0.5, 0.36)
    const tail = pulseTrack(60, 0.5, 0.18)
    head.timeline.levels[1][2] = 0.95
    for (let i = 61; i < 800; i += 50) head.timeline.levels[1][i] = 0.32
    for (const i of [136, 336, 536, 736]) head.timeline.levels[1][i] = 0
    const plan = planSmartMix(60, 30, tail, head)!
    const beat = (plan.startAt + 0.36 - 0.18) / 0.5
    expect(beat).toBeCloseTo(Math.round(beat))
    expect(plan.seconds).toBeGreaterThan(3)
    expect(plan.offset).toBe(0)
  })

  it.each([
    [40, 3],
    [10, 5],
  ])('adapts the same fading outro to %i quiet intro windows', (quiet, seconds) => {
    const tail = Array.from(
      { length: 70 },
      (_, i) => (i < 12 ? 0.011 : i < 22 ? 0.02 : i < 47 ? 0.011 : 0.08) ** 2,
    )
    const head = Array.from({ length: 70 }, (_, i) => (i < quiet! ? 0.01 : 0.08) ** 2)
    const cues = { leading: 0, trailing: 0, fadeTail: 5, edgePower: { head, tail } }
    const plan = planSmartMix(
      60,
      60,
      { timeline: null, silence: cues },
      { timeline: null, silence: cues },
    )!
    expect(plan.seconds).toBe(seconds)
    expect(plan.offset).toBe(0)
    expect(plan.startAt + plan.seconds).toBe(60)
  })

  it('shortens the beat-aligned overlap to fit drift without discarding the intro', () => {
    const tail = pulseTrack(60, 0.5, 0.18)
    const head = pulseTrack(30, 0.515, 0.12)
    const plan = planSmartMix(60, 30, tail, head)!
    expect(plan.seconds).toBeGreaterThan(1.25)
    expect((plan.seconds / 0.515) * 0.015).toBeLessThanOrEqual(0.5 / 8)
    const beat = (plan.startAt + 0.12 - 0.18) / 0.5
    expect(beat).toBeCloseTo(Math.round(beat))
    expect(plan.offset).toBe(0)
  })

  it.each([3, 4])('keeps a pickup and aligns recurring accents in a %i-beat cycle', (cycle) => {
    const tail = pulseTrack(60, 0.5, 0)
    const head = pulseTrack(30, 0.5, 0)
    for (const [track, phase] of [
      [tail, 0],
      [head, 1],
    ] as const) {
      const levels = track.timeline.levels[1]
      for (let beat = 0; beat * 50 < levels.length; beat++)
        levels[beat * 50] = beat % cycle === phase ? 1 : 0.65
    }
    head.timeline.levels[1][150] = 0 // Missing a weak beat must not shift the inferred phase.
    const plan = planSmartMix(60, 30, tail, head)!
    expect(plan.offset).toBe(0)
    expect((plan.startAt + 0.5) % (cycle * 0.5)).toBeCloseTo(0)
    expect(plan.startAt + plan.seconds).toBeCloseTo(60)
  })

  it('does not change the chosen phase for an isolated accent on a steady grid', () => {
    const tail = pulseTrack(60, 0.5, 0)
    const head = pulseTrack(30, 0.5, 0)
    const baseline = planSmartMix(60, 30, tail, head)
    for (const track of [tail, head]) {
      const levels = track.timeline.levels[1]
      for (let frame = 0; frame < levels.length; frame += 50) levels[frame] = 0.65
    }
    tail.timeline.levels[1][5500] = 1
    head.timeline.levels[1][50] = 1
    expect(planSmartMix(60, 30, tail, head)).toEqual(baseline)
  })

  it('waits for the next supported beat when a media update misses the ideal cue', () => {
    const tail = pulseTrack(60, 0.5, 0.28)
    const head = pulseTrack(30, 0.5, 0.12)
    const ideal = planSmartMix(60, 30, tail, head)!
    const late = planSmartMix(60, 30, tail, head, ideal.startAt + 0.13)!
    expect(late.startAt - ideal.startAt).toBeCloseTo(0.5)
    expect(late.startAt + late.seconds).toBeCloseTo(60)
  })

  it('uses a short handoff when the incoming beat starts after the overlap', () => {
    const head = pulseTrack(30, 0.5, 0.12)
    head.timeline.levels[1].fill(0, 0, 510)
    expect(planSmartMix(60, 30, pulseTrack(60, 0.5, 0), head)!.seconds).toBe(1)
  })

  it('preserves quiet material on either stereo channel and leaves a safety margin', () => {
    const left = new Float32Array(10000)
    const right = new Float32Array(10000)
    left.fill(0.1, 900, 8000)
    right.fill(0.0002, 500, 9500)
    const silence = measureMixSilence([left, right], 1000)
    expect(silence.leading).toBeCloseTo(0.45)
    expect(silence.trailing).toBeCloseTo(0.45)
    const track = { timeline: null, silence }
    const plan = planSmartMix(10, 10, track, track)!
    expect(plan.offset).toBeCloseTo(0.45)
    expect(plan.startAt + plan.seconds).toBeCloseTo(9.55)
  })

  it('trims a long codec noise floor beyond the old scheduling window', () => {
    const rate = 8000
    let seed = 9
    const samples = Float32Array.from({ length: 30 * rate }, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return i < 20 * rate ? 0.1 : (seed / 2 ** 32 - 0.5) * 0.0013
    })
    samples[26 * rate] = 0.0015
    const silence = measureMixSilence([samples], rate)
    expect(silence.trailing).toBeCloseTo(9.95)
    const plan = planSmartMix(30, 30, { timeline: null, silence }, { timeline: null })!
    expect(plan.startAt + plan.seconds).toBeCloseTo(20.05)
    const resampled = Float32Array.from({ length: samples.length * 2 }, (_, i) => {
      const n = i >> 1
      return i % 2 ? (samples[n]! + (samples[n + 1] ?? samples[n]!)) / 2 : samples[n]!
    })
    expect(measureMixSilence([resampled], rate * 2).trailing).toBeCloseTo(9.95, 1)
  })

  it('keeps an isolated final hit even after a long pause', () => {
    const samples = new Float32Array(10000)
    samples[9700] = 0.05
    expect(measureMixSilence([samples], 1000).trailing).toBeCloseTo(0.23)
  })

  it('maintains unit summed power throughout the overlap', () => {
    for (const t of [0, 0.1, 0.5, 0.7, 1]) {
      const gains = equalPowerGains(t)
      expect(gains.incoming ** 2 + gains.outgoing ** 2).toBeCloseTo(1)
    }
    expect(equalPowerGains(1)).toEqual({ incoming: 1, outgoing: 0 })
  })
})
