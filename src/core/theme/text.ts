import type { LyricLine } from '../types'
import { controlPalette, sanitizeThemeStyle, type ThemeStyle, type ThemeVariants } from './palette'

export const TEXT_GROUPS = {
  metadataColors: ['title', 'artist', 'album', 'time'],
  lyricColors: ['past', 'lyric', 'upcoming', 'duet', 'harmony', 'translation', 'roman'],
} as const
export type TextGroup = keyof typeof TEXT_GROUPS
export type TextRole = (typeof TEXT_GROUPS)[TextGroup][number]
export const TEXT_TONES = ['white', 'primary', 'secondary', 'highlight'] as const
export type TextTone = (typeof TEXT_TONES)[number]
export interface TextColors {
  enabled: boolean
  style: ThemeStyle
  tones: Partial<Record<TextRole, TextTone>>
}

// 仅在开启配色后生效。已唱行留浅色，未唱行保持中性，亮度仍由歌词引擎控制。
const defaults: Record<TextRole, TextTone> = {
  title: 'primary',
  artist: 'secondary',
  album: 'highlight',
  time: 'white',
  past: 'highlight',
  lyric: 'primary',
  upcoming: 'white',
  duet: 'secondary',
  harmony: 'highlight',
  translation: 'primary',
  roman: 'highlight',
}

export function sanitizeTextColors(
  group: TextGroup,
  saved?: {
    enabled?: unknown
    style?: unknown
    tones?: Partial<Record<TextRole | 'context', unknown>>
  } | null,
): TextColors {
  const tones: TextColors['tones'] = {}
  // 旧版「其他行」同时控制前后两段。迁移后可分别调整，已有分项优先。
  const context = TEXT_TONES.find((tone) => tone === saved?.tones?.context)
  for (const role of TEXT_GROUPS[group]) {
    const legacy = role === 'past' || role === 'upcoming' ? context : undefined
    const fallback = role === 'translation' ? tones.lyric : legacy
    tones[role] =
      TEXT_TONES.find((tone) => tone === saved?.tones?.[role]) ?? fallback ?? defaults[role]
  }
  return { enabled: saved?.enabled === true, style: sanitizeThemeStyle(saved?.style), tones }
}

// 以时间轴的高亮和完成状态为准，不能根据行号判断重叠的声部。
// 副歌词可以属于对唱的第二声部，演唱时优先按副歌词上色。
export function lyricLineColor(
  line: Pick<LyricLine, 'agent' | 'background'>,
  highlighted: boolean,
  completed: boolean,
): string {
  if (!highlighted) return completed ? 'var(--song-past, white)' : 'var(--song-upcoming, white)'
  if (line.background) return 'var(--song-harmony, white)'
  return line.agent === 'secondary' ? 'var(--song-duet, white)' : 'var(--song-lyric, white)'
}

export function textPalette(variants: ThemeVariants, style: ThemeStyle) {
  const colors = controlPalette(variants[style], style)
  // 适当提亮，给小字号和半透明的次要文字留出亮度余量。
  const lighten = (color: string) => `color-mix(in srgb, ${color} 76%, white)`
  return {
    white: 'white',
    primary: lighten(colors.primary),
    secondary: lighten(colors.secondary),
    highlight: lighten(colors.highlight),
  }
}

export type TextColorVariables = Record<`--song-${TextRole}`, string>

/** 主窗口、进度预览和独立歌词窗口共用同一组结果，颜色变化不重建歌词。 */
export function resolveTextColors(
  variants: ThemeVariants,
  settings: Record<TextGroup, TextColors>,
): TextColorVariables {
  const result = {} as TextColorVariables
  for (const group of ['metadataColors', 'lyricColors'] as const) {
    const selection = settings[group]
    const palette = selection.enabled ? textPalette(variants, selection.style) : null
    for (const role of TEXT_GROUPS[group]) {
      result[`--song-${role}`] = palette?.[selection.tones[role] ?? defaults[role]] ?? 'white'
    }
  }
  return result
}
