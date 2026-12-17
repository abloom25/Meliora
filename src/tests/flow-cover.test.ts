import { describe, expect, it } from 'vitest'
import { FLOW_SIZE, sampleCover } from '../core/theme/flow-cover'
import { chroma, toLab, tone } from '../core/theme/oklab'
import { THEME_SAMPLE_SIZE as SIZE, extractThemeVariantsFromPixels } from '../core/theme/palette'

function cover(pixel: (x: number, y: number) => number[]): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4)
  for (let i = 0; i < SIZE * SIZE; i++) pixels.set(pixel(i % SIZE, Math.floor(i / SIZE)), i * 4)
  return pixels
}

describe('spatial cover field', () => {
  it('keeps the original palette and the left/right positions of contrasting colors', () => {
    const data = cover((x) => (x < SIZE / 2 ? [249, 30, 62, 255] : [14, 64, 250, 255]))
    const { theme, flow } = sampleCover(data)!
    expect(theme).toEqual(extractThemeVariantsFromPixels(data, SIZE, SIZE))
    expect(flow).toEqual(sampleCover(data)!.flow)
    expect(flow.length).toBe(2 * FLOW_SIZE ** 2 * 4)
    const left = FLOW_SIZE * FLOW_SIZE * 2
    const right = left + (FLOW_SIZE - 1) * 4
    expect(flow[left]! - flow[left + 2]!).toBeGreaterThan(90)
    expect(flow[right + 2]! - flow[right]!).toBeGreaterThan(90)
    expect(flow.slice(flow.length / 2, flow.length / 2 + 4)).toEqual(
      new Uint8Array([249, 30, 62, 255]),
    )
  })

  it('keeps the original smooth tonal range and unmodified sleeve texture', () => {
    for (const level of [0, 96, 180, 255]) {
      const { flow } = sampleCover(cover(() => [level, level, level, 255]))!
      const detail = flow.length / 2
      expect(flow.slice(detail, detail + 4)).toEqual(new Uint8Array([level, level, level, 255]))
      const neutral = toLab({ r: level, g: level, b: level })
      const field = toLab({ r: flow[0]!, g: flow[1]!, b: flow[2]! })
      expect(field.l).toBeCloseTo(0.22 + 0.55 * neutral.l, 2)
    }
  })

  it('retains the brightness and hue of the first palette for saturated artwork', () => {
    for (const rgb of [
      { r: 54, g: 92, b: 238 },
      { r: 244, g: 180, b: 46 },
      { r: 192, g: 45, b: 65 },
    ]) {
      const { flow } = sampleCover(cover(() => [rgb.r, rgb.g, rgb.b, 255]))!
      const c = toLab(rgb)
      const expected = tone(c, 0.28 + 0.65 * c.l, Math.min(0.235, 0.04 + chroma(c) * 1.4))
      expect(flow.slice(0, 4)).toEqual(new Uint8Array([expected.r, expected.g, expected.b, 255]))
    }
  })

  it.each([0, 122, 255])(
    'keeps a neutral %i sleeve neutral without amplifying corner logos',
    (v) => {
      const { flow } = sampleCover(
        cover((x, y) => (x < 3 && y < 3 ? [255, 0, 0, 255] : [v, v, v, 255])),
      )!
      for (let i = 0; i < flow.length / 2; i += 4) {
        expect(flow[i]).toBe(flow[i + 1])
        expect(flow[i]).toBe(flow[i + 2])
      }
      expect(flow[0]).toBeGreaterThan(0)
      expect(flow[0]).toBeLessThan(255)
    },
  )

  it('ignores hidden RGB and rejects fully transparent or malformed input', () => {
    const data = cover((x, y) => (x === 0 && y === 0 ? [200, 100, 80, 255] : [0, 255, 0, 0]))
    const { flow } = sampleCover(data)!
    expect(flow.slice(flow.length / 2, flow.length / 2 + 4)).toEqual(
      new Uint8Array([50, 25, 20, 255]),
    )
    expect(sampleCover(new Uint8ClampedArray(data.length))).toBeNull()
    expect(sampleCover(new Uint8ClampedArray(3))).toBeNull()
  })
})
