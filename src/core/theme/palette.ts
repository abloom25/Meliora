import { coverColors, type CoverColors } from './clusters'
import { chroma, luminance, toLab, tone, type Lab, type RGB } from './oklab'

export const THEME_SAMPLE_SIZE = 72
export const THEME_STYLES = ['mono', 'natural', 'soft', 'balanced', 'colorful', 'contrast'] as const
export type ThemeStyle = (typeof THEME_STYLES)[number]
export const DEFAULT_THEME_STYLE: ThemeStyle = 'balanced'
export type ThemeVariants = Record<ThemeStyle, ThemeColor>
const NEUTRAL_CHROMA = 0.013
// 在 OKLCH 中独立调节色度，避免靠降低亮度或透明度来柔化控件。
const CHROMA_SCALE: Record<ThemeStyle, number> = {
  mono: 1,
  natural: 1,
  soft: 0.36,
  balanced: 0.6,
  colorful: 0.8,
  contrast: 1,
}

export interface ThemeColor {
  accent: string
  accentSoft: string
  secondary: string
  ambient: string
  glow: string
  onAccent: string
  rgb: string
  /** 动态封面遮罩的不透明度增量。 */
  shade: number
}

export function sanitizeThemeStyle(value: unknown): ThemeStyle {
  return THEME_STYLES.find((style) => style === value) ?? DEFAULT_THEME_STYLE
}

export function controlPalette(theme: ThemeColor, style: ThemeStyle) {
  return {
    white: 'rgb(239 241 244)',
    primary: theme.accent,
    secondary: theme.secondary,
    highlight: style === 'colorful' ? theme.glow : theme.accentSoft,
  }
}

/** 全宽进度条和设置中的色带共享三个色标。未开启配色时保留经典半透明白色。 */
export function progressColors(variants: ThemeVariants, style: ThemeStyle | null) {
  if (!style) {
    const white = 'rgb(255 255 255 / 0.56)'
    return { start: white, middle: white, end: white }
  }
  const theme = variants[style]
  const start = theme.accent
  const end = style === 'colorful' ? theme.glow : theme.secondary
  const middle = style === 'colorful' ? theme.secondary : `color-mix(in srgb, ${start}, ${end})`
  return { start, middle, end }
}

function unit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function spread(mask: number): number {
  let occupied = 0
  for (; mask; mask &= mask - 1) occupied++
  return occupied / 16
}

function hueSimilarity(x: Lab, y: Lab): number {
  return (x.a * y.a + x.b * y.b) / (chroma(x) * chroma(y))
}

interface RankedColor {
  color: Lab
  score: number
}

function rankColors({ colors, mean }: CoverColors): RankedColor[] {
  // 不按明度删像素，夜景和浅色封面仍有机会保留色相。近灰不参与色相比较。
  const tinted = colors.filter((color) => chroma(color) >= NEUTRAL_CHROMA)
  return tinted
    .map((color) => {
      const coverage = color.weight / mean.weight
      // 同色渐变可能分散在几个明度区间，共享一部分面积票数。
      let support = 0
      for (const other of tinted) {
        if (hueSimilarity(color, other) > 0.91) support += other.weight / mean.weight
      }
      const area = 0.55 * coverage + 0.45 * support
      const c = chroma(color)
      const saturation = unit(c / 0.17)
      const lightness = 1 - Math.abs(color.l - 0.63)
      const distance = unit(Math.hypot(color.a - mean.a, color.b - mean.b) / 0.18)
      const score =
        0.35 * Math.sqrt(area) +
        0.2 * saturation +
        0.15 * lightness +
        0.15 * Math.sqrt(spread(color.regions)) +
        0.1 * distance +
        0.05 * color.center

      // 角落的小标志需要更大面积，少量压缩噪点不能借同色大块的权重胜出。
      const minimum = 0.02 + 0.025 * (1 - color.center)
      const confidence = unit((support - minimum) / 0.06) * unit(coverage / 0.025)
      // 暖调人像常在中心形成多块相近的浅橙色，适当减小中心偏好，保留周围的配色。
      const warmCenter =
        color.a > 0 &&
        color.b > color.a * 0.4 &&
        color.b < color.a * 2.8 &&
        color.l > 0.5 &&
        c < 0.125
      const bias = warmCenter ? 1 - 0.14 * unit((color.center - 0.65) / 0.25) : 1
      return { color, score: score * confidence * bias }
    })
    .filter(({ score }) => score > 0)
    .sort((x, y) => y.score - x.score)
}

// 同时避开已经选中的各个色相。只接受有足够画面支撑的颜色，避免放大边角噪声。
function distinctColor(
  ranked: RankedColor[],
  selected: Lab[],
  minAngle: number,
  maxAngle = 180,
): Lab | undefined {
  let result: Lab | undefined
  let best = 0
  const threshold = 1 - Math.cos((minAngle * Math.PI) / 180)
  const limit = 1 - Math.cos((maxAngle * Math.PI) / 180)
  for (const candidate of ranked) {
    if (candidate.score < ranked[0]!.score * 0.4) break
    const difference = Math.min(
      ...selected.map((color) => 1 - hueSimilarity(color, candidate.color)),
    )
    if (difference < threshold || difference > limit) continue
    const score = candidate.score * Math.sqrt(difference)
    if (score > best) {
      best = score
      result = candidate.color
    }
  }
  return result
}

function rotate(source: Lab, degrees: number): Lab {
  const angle = (degrees * Math.PI) / 180
  return {
    l: source.l,
    a: source.a * Math.cos(angle) - source.b * Math.sin(angle),
    b: source.a * Math.sin(angle) + source.b * Math.cos(angle),
  }
}

function css({ r, g, b }: RGB): string {
  return `rgb(${r} ${g} ${b})`
}

function buildTheme(
  primary: Lab,
  secondary: Lab,
  glowSource: Lab,
  base: Lab,
  brightness: number,
  style: ThemeStyle,
): ThemeColor {
  const shade = Math.max(-0.09, Math.min(0.16, (Math.sqrt(brightness) - 0.42) * 0.32))
  const c = chroma(primary)
  const neutral = c < NEUTRAL_CHROMA
  const scale = CHROMA_SCALE[style]
  const minChroma = style === 'contrast' ? 0.18 : style === 'colorful' ? 0.055 : 0
  function intensity(source: Lab, gain: number, limit: number): number {
    return neutral ? 0 : Math.max(minChroma, Math.min(limit, chroma(source) * gain) * scale)
  }
  const vivid = intensity(primary, 1.06 + 0.48 * (1 - primary.l), 0.21)
  const ambient = tone(
    base,
    0.19 + base.l * 0.09,
    neutral ? 0 : Math.min(0.068, chroma(base) * 0.7) * scale,
  )
  const secondaryColor = tone(
    secondary,
    secondary === primary ? 0.66 : 0.69 + secondary.l * 0.09,
    intensity(secondary, 1.24, 0.19),
  )

  // 以暗色面板和封面中段遮罩估算背景亮度，在映射到 sRGB 后再检查控件对比度。
  const surface = Math.max(luminance(ambient), 0.035 + brightness * (0.3 - shade) ** 2)
  let lightness = neutral ? 0.81 + primary.l * 0.055 : 0.71 + primary.l * 0.13
  let accent = tone(primary, lightness, vivid)
  while (lightness < 0.91 && (luminance(accent) + 0.05) / (surface + 0.05) < 4.5) {
    lightness += 0.01
    accent = tone(primary, lightness, vivid)
  }
  const soft = tone(primary, Math.min(0.95, lightness + 0.105), vivid * 0.56)
  const glow = tone(glowSource, 0.745, intensity(glowSource, 1.55, 0.22))
  const ink = tone(primary, 0.18, neutral ? 0 : Math.min(c * 0.4, 0.035))
  return {
    accent: css(accent),
    accentSoft: css(soft),
    rgb: `${accent.r}, ${accent.g}, ${accent.b}`,
    secondary: css(secondaryColor),
    ambient: css(ambient),
    glow: css(glow),
    onAccent: css(ink),
    shade,
  }
}

/** 同一份聚类生成全部预览，切换风格时不会再读图、聚类或等待 Worker。 */
function makeVariants(
  ranked: RankedColor[],
  base: Lab,
  mean: Lab,
  brightness: number,
): ThemeVariants {
  const primary = ranked[0]?.color ?? { l: mean.l, a: 0, b: 0 }
  const neutral = chroma(primary) < NEUTRAL_CHROMA
  const alternate = distinctColor(ranked, [primary], 31)
  const simple = alternate ?? primary
  // 均衡优先使用封面中相近的第二色，有远色时也保留原配色。仅在缺色时补一个邻近色。
  const balanced = distinctColor(ranked, [primary], 28, 80) ?? alternate ?? rotate(primary, 36)
  // 多彩优先取真实的三个色相。遇到单色或双色封面，在空缺的一侧补色。
  const second = distinctColor(ranked, [primary], 55) ?? rotate(primary, 56)
  const direction = primary.a * second.b - primary.b * second.a
  const third =
    distinctColor(ranked, [primary, second], 48) ?? rotate(primary, direction < 0 ? 56 : -56)
  // 只有显式选择撞色才为黑白封面着色。
  const lead = neutral ? toLab({ r: 86, g: 163, b: 240 }) : primary
  const opposite = distinctColor(ranked, [lead], 140) ?? rotate(lead, 180)
  return {
    mono: buildTheme(primary, primary, primary, primary, brightness, 'mono'),
    natural: buildTheme(primary, simple, simple, base, brightness, 'natural'),
    soft: buildTheme(primary, simple, simple, base, brightness, 'soft'),
    balanced: buildTheme(primary, balanced, balanced, base, brightness, 'balanced'),
    colorful: buildTheme(primary, second, third, base, brightness, 'colorful'),
    contrast: buildTheme(lead, opposite, opposite, lead, brightness, 'contrast'),
  }
}

export function createThemeVariants(color: RGB): ThemeVariants {
  const source = toLab(color)
  const ranked = chroma(source) >= NEUTRAL_CHROMA ? [{ color: source, score: 1 }] : []
  return makeVariants(ranked, source, source, luminance(color))
}

/** Worker 和主线程共用。只有无有效像素才返回 null，黑白封面也有自己的主题。 */
export function extractThemeVariantsFromPixels(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): ThemeVariants | null {
  const cover = coverColors(pixels, width, height)
  if (!cover) return null
  return themeFromCover(cover)
}

export function themeFromCover(cover: CoverColors): ThemeVariants {
  const base = cover.colors.reduce((largest, color) =>
    color.weight > largest.weight ? color : largest,
  )
  return makeVariants(rankColors(cover), base, cover.mean, cover.luminance)
}
