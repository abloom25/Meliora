import { describe, expect, it } from 'vitest'
import { createBeatEnvelope } from '../core/analysis/beat-envelope'
import { blendFlowCovers, coverProgress, createFlowMotion } from '../core/motion/flow'
import { createBeatVisualRenderer } from '../platform/web/beat-visuals'

describe('flow motion', () => {
  it('varies the starting phase per song without changing the underlying wave speed', () => {
    const a = createFlowMotion('one')
    const b = createFlowMotion('two')
    expect(a.state.time).toBe(createFlowMotion('one').state.time)
    expect(a.state.time).not.toBe(b.state.time)
    const gap = b.state.time - a.state.time
    for (const motion of [a, b]) {
      motion.advance(2, 1, 0.65, { level: 1, sustain: 1, bands: [1, 0.6, 0.8] })
      expect(motion.state.energy).toBeCloseTo(1 - Math.exp(-2 / 0.85))
    }
    expect(b.state.time - a.state.time).toBeCloseTo(gap)
  })

  it('keeps the visible blend as the starting point on rapid skips', () => {
    const a = new Uint8Array([0, 80, 160, 255])
    const b = new Uint8Array([120, 160, 40, 255])
    const c = new Uint8Array([10, 0, 0, 255])
    const visible = blendFlowCovers(a, b, 0.25)
    expect(blendFlowCovers(visible, c, 0)).toEqual(new Uint8Array([30, 100, 130, 255]))
    expect(blendFlowCovers(visible, c, 1)).toBe(c)
  })

  it('settles from an accent and stops requesting frames after a pause', () => {
    const motion = createFlowMotion()
    motion.advance(0.1, 1, 0.65, { level: 1, sustain: 1, bands: [] })
    const peak = motion.state.pulse
    expect(motion.settle(0.05)).toBe(true)
    expect(motion.state.pulse).toBeGreaterThan(0)
    expect(motion.state.pulse).toBeLessThan(peak)
    expect(motion.settle(1)).toBe(false)
    expect(motion.state.pulse).toBe(0)
  })

  it('ignores decorative meter movement and integrates speed without jumping', () => {
    const motion = createFlowMotion()
    const idle = { level: 0, sustain: 0, bands: [1, 0.1, 0.4, 0.8, 0.2] }
    motion.advance(1, 1, 0.65, idle)
    motion.advance(1, 2, 0.65, idle)
    motion.advance(1, 0, 0, idle)
    expect(motion.state).toEqual({ time: 3, pulse: 0, energy: 0, sheen: 0 })
  })

  it.each([30, 20, 12])('separates 120 BPM kicks at default intensity and %i fps', (fps) => {
    // 分析器每秒采样 60 次，渲染帧可能恰好落在鼓点之后。
    const stride = 60 / fps
    for (let phase = 0; phase < stride; phase++) {
      const envelope = createBeatEnvelope()
      const motion = createFlowMotion()
      for (let frame = 0; frame < 90; frame++) {
        const level = envelope.update({
          power: frame % 30 === 0 ? 1 : 0,
          dtSeconds: 1 / 60,
          nowMs: 1 + (frame * 1000) / 60,
          periodMs: 500,
          rate: 1,
        })
        if (frame % stride !== phase) continue
        motion.advance(1 / fps, 1, 0.28, { level, sustain: 0, bands: [] })
        if (frame % 30 === phase) expect(motion.state.pulse).toBeGreaterThan(0.3)
        if ((frame % 30) + stride >= 30) expect(motion.state.pulse).toBeLessThan(0.07)
      }
    }
  })

  it('keeps bass motion independent of short accents and lets treble glints fade', () => {
    const beat = createFlowMotion()
    const bass = createFlowMotion()
    const bed = { level: 0, sustain: 0.8, bands: [1, 1, 0, 0, 0] }
    beat.advance(0.1, 1, 0.28, { ...bed, level: 1, bands: [1, 1, 0, 1, 1] })
    bass.advance(0.1, 1, 0.28, bed)
    expect(bass.state.pulse).toBe(0)
    expect(bass.state.energy).toBeGreaterThan(0)
    expect(beat.state.time).toBe(bass.state.time)
    const glint = beat.state.sheen
    expect(glint).toBeGreaterThan(0)
    for (let i = 0; i < 9; i++) beat.advance(1 / 30, 1, 0.28, bed)
    expect(beat.state.pulse).toBeLessThan(0.01)
    expect(beat.state.sheen).toBeLessThan(glint * 0.25)
    expect(beat.state.energy).toBeGreaterThan(bass.state.energy)
  })

  it('uses fast attacks for beats, slower sustained motion and distinct treble glints', () => {
    const motion = createFlowMotion()
    const renderer = createBeatVisualRenderer({})
    renderer.renderBeat(1, 0.8)
    renderer.renderSpectrum([0.8, 0.4, 0.6, 0, 0])
    motion.advance(0.05, 1, 0.65, renderer.signal)
    const peak = motion.state.pulse
    expect(peak).toBeGreaterThan(0.8)
    expect(motion.state.energy).toBeLessThan(0.1)
    expect(motion.state.sheen).toBe(0)
    renderer.renderSpectrum([0, 0, 0, 1, 1])
    motion.advance(0.1, 1, 0.65, renderer.signal)
    expect(motion.state.sheen).toBeGreaterThan(0.5)
    renderer.renderBeat(0, 0)
    motion.advance(0.1, 1, 0.65, renderer.signal)
    expect(motion.state.pulse).toBeLessThan(peak)
    expect(motion.state.energy).toBeGreaterThan(0)
    motion.advance(0.1, 1, 0, renderer.signal)
    expect(motion.state).toMatchObject({ pulse: 0, energy: 0, sheen: 0 })
  })

  it('uses mix gains during handoff and resumes from an interrupted transition', () => {
    const from = new Uint8Array([0, 255, 0, 255])
    const to = new Uint8Array([240, 15, 80, 255])
    const amount = coverProgress(3, { incomingGain: 0.2, outgoingGain: 0.6 })
    expect(amount).toBe(0.25)
    expect(blendFlowCovers(from, to, amount)).toEqual(new Uint8Array([60, 195, 20, 255]))
    expect(blendFlowCovers(from, to, coverProgress(0, null))).toBe(from)
    expect(blendFlowCovers(from, to, coverProgress(2, null))).toBe(to)
    expect(coverProgress(0.4, { incomingGain: 0, outgoingGain: 0 })).toBe(coverProgress(0.4, null))
  })
})
