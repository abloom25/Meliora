import { coverColors, type CoverColors, type Swatch } from './clusters'
import { chroma, tone } from './oklab'
import { THEME_SAMPLE_SIZE, themeFromCover, type ThemeVariants } from './palette'

export const FLOW_SIZE = THEME_SAMPLE_SIZE / 2
export interface CoverAppearance {
  theme: ThemeVariants
  /** 两层同尺寸 RGBA。第一层是连续色场，第二层只在模糊后叠加，保留原封面的明暗结构。 */
  flow: Uint8Array
}

function focalColors({ colors, mean }: CoverColors): Swatch[] {
  // 小标志与压缩噪声不应占据大面积背景。优先选择有面积支持的颜色，再补差异大的色块。
  const candidates = colors.filter((c) => c.weight >= mean.weight * 0.025)
  const selected: Swatch[] = []
  while (selected.length < 6 && candidates.length) {
    let best = -1
    let index = 0
    candidates.forEach((c, i) => {
      let separation = 1
      for (const other of selected) {
        const distance = Math.hypot(c.a - other.a, c.b - other.b, (c.l - other.l) * 0.26)
        separation = Math.min(separation, distance)
      }
      const score =
        Math.sqrt(c.weight / mean.weight) * (0.34 + Math.min(1, chroma(c) * 8)) * separation
      if (score > best) {
        index = i
        best = score
      }
    })
    selected.push(candidates.splice(index, 1)[0]!)
  }
  return selected
}

function createField(cover: CoverColors): Uint8Array {
  const colors = focalColors(cover)
  const tinted = colors.some((c) => chroma(c) > 0.026)
  const stops = colors.map((c, index) => {
    // 将集中在画心的一簇颜色向四周铺开，保留原有左右、上下关系。
    const angle = index * 2.4 - 2.5
    const x = 0.5 + (c.x - 0.5) * 1.5 + Math.cos(angle) * 0.18
    const y = 0.5 + (c.y - 0.5) * 1.5 + Math.sin(angle) * 0.18
    const saturation = chroma(c)
    const colored = tinted && saturation > 0.018
    const lightness = colored ? 0.28 + 0.65 * c.l : 0.22 + 0.55 * c.l
    const rgb = tone(c, lightness, colored ? Math.min(0.235, 0.04 + saturation * 1.4) : 0)
    const weight = Math.pow(c.weight / cover.mean.weight, 0.32) * (colored ? 2 : 0.58)
    return { x, y, rgb, weight }
  })
  // 多彩封面的互补色经常有相同的重心。只分离过近的色块，防止它们全程混成灰褐色。
  const limit = (n: number): number => Math.min(0.95, Math.max(0.05, n))
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 0; i < stops.length; i++) {
      const a = stops[i]!
      for (let j = i + 1; j < stops.length; j++) {
        const b = stops[j]!
        const dx = a.x - b.x
        const dy = a.y - b.y
        const distance = Math.hypot(dx, dy)
        const push = ((0.43 - distance) / Math.max(0.001, distance)) * 0.48
        if (push <= 0) continue
        a.x = limit(a.x + dx * push)
        a.y = limit(a.y + dy * push)
        b.x = limit(b.x - dx * push)
        b.y = limit(b.y - dy * push)
      }
    }
  }
  const data = new Uint8Array(FLOW_SIZE * FLOW_SIZE * 4 * 2)
  for (let i = 0; i < FLOW_SIZE ** 2; i++) {
    const x = ((i % FLOW_SIZE) + 0.5) / FLOW_SIZE
    const y = (Math.floor(i / FLOW_SIZE) + 0.5) / FLOW_SIZE
    let total = 0
    let red = 0
    let green = 0
    let blue = 0
    for (const stop of stops) {
      const distance = (x - stop.x) ** 2 + (y - stop.y) ** 2
      const weight = stop.weight * Math.exp(-distance * 22)
      red += weight * stop.rgb.r
      green += weight * stop.rgb.g
      blue += weight * stop.rgb.b
      total += weight
    }
    data[i * 4] = Math.round(red / total)
    data[i * 4 + 1] = Math.round(green / total)
    data[i * 4 + 2] = Math.round(blue / total)
    data[i * 4 + 3] = 255
  }
  return data
}

/** 共用一次 72×72 采样与 OKLab 聚类。每张封面只缓存约 10 KiB 的流动纹理。 */
export function sampleCover(pixels: Uint8ClampedArray): CoverAppearance | null {
  const cover = coverColors(pixels, THEME_SAMPLE_SIZE, THEME_SAMPLE_SIZE)
  if (!cover) return null
  const flow = createField(cover)
  for (let i = 0; i < FLOW_SIZE ** 2; i++) {
    const offset = (Math.floor(i / FLOW_SIZE) * THEME_SAMPLE_SIZE + (i % FLOW_SIZE)) * 8
    const target = flow.length / 2 + i * 4
    // 预乘透明度再缩小，避免透明像素中残存的颜色在 mipmap 里渗出来。
    for (let channel = 0; channel < 3; channel++) {
      let sum = 0
      for (const j of [
        offset,
        offset + 4,
        offset + THEME_SAMPLE_SIZE * 4,
        offset + THEME_SAMPLE_SIZE * 4 + 4,
      ]) {
        sum += pixels[j + channel]! * pixels[j + 3]!
      }
      flow[target + channel] = Math.round(sum / (4 * 255))
    }
    flow[target + 3] = 255
  }
  return { theme: themeFromCover(cover), flow }
}
