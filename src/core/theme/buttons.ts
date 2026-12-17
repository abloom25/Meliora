import { controlPalette, type ThemeColor, type ThemeStyle } from './palette'

export const BUTTON_GROUPS = ['transport', 'actions', 'navigation'] as const
export const BUTTON_TONES = ['auto', 'white', 'primary', 'secondary', 'highlight'] as const
export type ButtonGroup = (typeof BUTTON_GROUPS)[number]
export type ButtonTone = (typeof BUTTON_TONES)[number]
type ColorPair<T> = { normal: T; hover: T }
export type ButtonColors = Record<ButtonGroup, ColorPair<ButtonTone>>

// 只保存色彩在封面中的角色。切歌时重新取值，不把上一首歌的 RGB 带到下一首。
export function sanitizeButtonColors(value?: unknown): ButtonColors {
  function read(group: ButtonGroup): ColorPair<ButtonTone> {
    const pair = (value as Partial<ButtonColors> | null)?.[group]
    return {
      normal: BUTTON_TONES.find((tone) => tone === pair?.normal) ?? 'auto',
      hover: BUTTON_TONES.find((tone) => tone === pair?.hover) ?? 'auto',
    }
  }
  return { transport: read('transport'), actions: read('actions'), navigation: read('navigation') }
}

export function resolveButtonColors(
  theme: ThemeColor,
  style: ThemeStyle,
  choices: ButtonColors = sanitizeButtonColors(),
) {
  const palette = controlPalette(theme, style)
  type Tone = keyof typeof palette
  const vivid = style === 'colorful'
  const quiet = style === 'soft' || style === 'natural'
  function pair(group: ButtonGroup, normal: Tone, hover: Tone): ColorPair<string> {
    const selected = choices[group]
    const rest = selected.normal === 'auto' ? normal : selected.normal
    const over = selected.hover === 'auto' ? hover : selected.hover
    return { normal: palette[rest], hover: palette[over] }
  }
  return {
    transport: pair('transport', style === 'soft' ? 'highlight' : 'primary', 'secondary'),
    actions: pair('actions', quiet ? 'white' : 'secondary', vivid ? 'highlight' : 'primary'),
    navigation: pair('navigation', vivid ? 'highlight' : 'white', quiet ? 'secondary' : 'primary'),
  }
}
