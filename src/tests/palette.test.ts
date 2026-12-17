import { describe, expect, it } from 'vitest'
import {
  createThemeVariants,
  extractThemeVariantsFromPixels,
  progressColors,
} from '../core/theme/palette'
import { resolveButtonColors, sanitizeButtonColors } from '../core/theme/buttons'
import {
  lyricLineColor,
  resolveTextColors,
  sanitizeTextColors,
  textPalette,
} from '../core/theme/text'
import { chroma, luminance, toLab, tone, type RGB } from '../core/theme/oklab'

type Pixel = [number, number, number, number]

function extract(pixel: (x: number, y: number) => Pixel) {
  const rgba = new Uint8ClampedArray(32 * 32 * 4)
  for (let i = 0; i < 32 * 32; i++) rgba.set(pixel(i % 32, Math.floor(i / 32)), i * 4)
  return extractThemeVariantsFromPixels(rgba, 32, 32)!.natural
}

function read(value: string): RGB {
  const match = /^rgb\((\d+) (\d+) (\d+)\)$/.exec(value)
  expect(match).not.toBeNull()
  return { r: Number(match![1]), g: Number(match![2]), b: Number(match![3]) }
}

describe('cover palette', () => {
  it('maps automatic groups and manual states to the current cover independently', () => {
    const choices = sanitizeButtonColors({ navigation: { hover: 'secondary' } })
    for (const r of [35, 185]) {
      const variants = createThemeVariants({ r, g: 92, b: 163 })
      const { colorful } = variants
      const colors = resolveButtonColors(colorful, 'colorful', choices)
      expect(colors.transport).toEqual({ normal: colorful.accent, hover: colorful.secondary })
      expect(colors.actions).toEqual({ normal: colorful.secondary, hover: colorful.glow })
      expect(colors.navigation).toEqual({ normal: colorful.glow, hover: colorful.secondary })
      expect(progressColors(variants, 'colorful')).toEqual({
        start: colorful.accent,
        middle: colorful.secondary,
        end: colorful.glow,
      })
      expect(progressColors(variants, null).start).toBe('rgb(255 255 255 / 0.56)')
    }
  })

  it('keeps classic text neutral and applies individual choices only to enabled roles', () => {
    const variants = createThemeVariants({ r: 80, g: 65, b: 184 })
    const preferences = {
      metadataColors: sanitizeTextColors('metadataColors'),
      lyricColors: sanitizeTextColors('lyricColors', {
        tones: { lyric: 'secondary', translation: 'white' },
      }),
    }
    expect(new Set(Object.values(resolveTextColors(variants, preferences)))).toEqual(
      new Set(['white']),
    )
    preferences.lyricColors.enabled = true
    const colors = resolveTextColors(variants, preferences)
    expect(colors['--song-lyric']).toBe(textPalette(variants, 'balanced').secondary)
    expect(colors['--song-title']).toBe('white')
    expect(colors['--song-translation']).toBe('white')
    expect(colors['--song-upcoming']).toBe('white')
    expect(colors['--song-past']).toBe(textPalette(variants, 'balanced').highlight)
  })

  it('uses the lead vocal tone for translations unless the listener picked a separate tone', () => {
    const defaults = sanitizeTextColors('lyricColors')
    expect(defaults.tones.translation).toBe(defaults.tones.lyric)
    const custom = sanitizeTextColors('lyricColors', { tones: { lyric: 'highlight' } })
    expect(custom.tones.translation).toBe('highlight')
    const separate = sanitizeTextColors('lyricColors', {
      tones: { lyric: 'highlight', translation: 'secondary' },
    })
    expect(separate.tones.translation).toBe('secondary')
  })

  it('migrates the shared context without overwriting an individual preference', () => {
    const old = sanitizeTextColors('lyricColors', { tones: { context: 'secondary' } })
    expect(old.tones).toMatchObject({ past: 'secondary', upcoming: 'secondary' })
    expect(old.tones).not.toHaveProperty('context')
    const partial = sanitizeTextColors('lyricColors', {
      tones: { context: 'secondary', past: 'white', duet: 'bad', harmony: 'primary' },
    })
    expect(partial.tones).toMatchObject({
      past: 'white',
      upcoming: 'secondary',
      duet: 'secondary',
      harmony: 'primary',
    })
  })

  it('prioritizes harmony over duet only while the line is highlighted', () => {
    const line = { agent: 'secondary', background: true } as const
    expect(lyricLineColor(line, false, false)).toContain('--song-upcoming')
    expect(lyricLineColor(line, true, false)).toContain('--song-harmony')
    expect(lyricLineColor(line, false, true)).toContain('--song-past')
    expect(lyricLineColor({ agent: 'secondary' }, true, true)).toContain('--song-duet')
  })

  it('separates three hues from a single color and offers a complementary pair', () => {
    const variants = createThemeVariants({ r: 43, g: 94, b: 202 })
    function angle(x: string, y: string): number {
      const left = toLab(read(x))
      const right = toLab(read(y))
      const delta = Math.atan2(left.b, left.a) - Math.atan2(right.b, right.a)
      return (Math.acos(Math.cos(delta)) * 180) / Math.PI
    }
    const { mono, soft, balanced, colorful, contrast } = variants
    expect(angle(mono.accent, mono.secondary)).toBeLessThan(4)
    expect(angle(soft.accent, soft.secondary)).toBeLessThan(4)
    expect(angle(balanced.accent, balanced.secondary)).toBeGreaterThan(30)
    expect(angle(balanced.accent, balanced.secondary)).toBeLessThan(42)
    expect(angle(colorful.accent, colorful.secondary)).toBeGreaterThan(50)
    expect(angle(colorful.accent, colorful.glow)).toBeGreaterThan(50)
    expect(angle(colorful.secondary, colorful.glow)).toBeGreaterThan(50)
    expect(angle(contrast.accent, contrast.secondary)).toBeGreaterThan(160)
  })

  it('softens strong colors without sacrificing control contrast', () => {
    const { soft, balanced, colorful } = createThemeVariants({ r: 24, g: 205, b: 86 })
    const strength = (value: string) => chroma(toLab(read(value)))
    expect(strength(soft.accent)).toBeLessThan(strength(balanced.accent))
    expect(strength(balanced.accent)).toBeLessThan(strength(colorful.accent))
    for (const theme of [soft, balanced]) {
      expect(strength(theme.secondary)).toBeLessThan(0.12)
      expect(
        (luminance(read(theme.accent)) + 0.05) / (luminance(read(theme.onAccent)) + 0.05),
      ).toBeGreaterThan(4.5)
    }
  })

  it('uses three colors found on the artwork before synthesizing new hues', () => {
    const pixels = new Uint8Array([245, 28, 25, 255, 15, 202, 34, 255, 23, 57, 224, 255])
    const { colorful } = extractThemeVariantsFromPixels(pixels, 3, 1)!
    const dominant = [colorful.accent, colorful.secondary, colorful.glow].map((value) => {
      const { r, g, b } = read(value)
      return [r, g, b].indexOf(Math.max(r, g, b))
    })
    expect(dominant.sort()).toEqual([0, 1, 2])
  })

  it('only adds a hue to monochrome covers when contrast is selected', () => {
    const variants = createThemeVariants({ r: 128, g: 128, b: 128 })
    for (const theme of [
      variants.mono,
      variants.natural,
      variants.soft,
      variants.balanced,
      variants.colorful,
    ]) {
      expect(chroma(toLab(read(theme.glow)))).toBeLessThan(0.001)
    }
    expect(chroma(toLab(read(variants.contrast.secondary)))).toBeGreaterThan(0.07)
  })

  it('returns no palette for empty, incomplete or fully transparent buffers', () => {
    expect(extractThemeVariantsFromPixels(new Uint8Array(0), 0, 0)).toBeNull()
    expect(extractThemeVariantsFromPixels(new Uint8Array(7), 2, 1)).toBeNull()
    expect(extractThemeVariantsFromPixels(new Uint8Array([255, 0, 0, 0]), 1, 1)).toBeNull()
  })

  it('preserves grayscale across all roles and rejects a small corner logo', () => {
    const palette = extract((x, y) => {
      if (x < 3 && y < 3) return [235, 32, 47, 255]
      const gray = x * 8
      return [gray, gray, gray, 255]
    })
    for (const key of [
      'accent',
      'accentSoft',
      'ambient',
      'glow',
      'secondary',
      'onAccent',
    ] as const) {
      const { r, g, b } = read(palette[key])
      expect([g, b]).toEqual([r, r])
    }
  })

  it('preserves a red motif against black and gives it a contrasting foreground', () => {
    const theme = extract((_, y) => (y >= 14 && y < 18 ? [240, 12, 40, 255] : [0, 0, 0, 255]))
    const accent = read(theme.accent)
    expect(accent.r).toBeGreaterThan(accent.g + 50)
    expect((luminance(accent) + 0.05) / (luminance(read(theme.onAccent)) + 0.05)).toBeGreaterThan(
      4.5,
    )
    expect(theme.rgb).toBe([accent.r, accent.g, accent.b].join(', '))
  })

  it('selects the same two hues on repeated blue gradient and orange covers', () => {
    const cover = (x: number): Pixel =>
      x < 24 ? [32 + x, 52 + x, 180 + x, 255] : [250, 132, 41, 255]
    const theme = extract(cover)
    expect(extract(cover)).toEqual(theme)
    const primary = read(theme.accent)
    const secondary = read(theme.secondary)
    expect(primary.b).toBeGreaterThan(primary.r)
    expect(secondary.r).toBeGreaterThan(secondary.b)
    expect(read(theme.glow).r).toBeGreaterThan(read(theme.glow).b)
  })

  it('weights partial transparency and does not discard translucent dark colors', () => {
    const theme = extract((x) => (x < 16 ? [12, 16, 55, 155] : [255, 30, 10, 1]))
    const accent = read(theme.accent)
    expect(accent.b).toBeGreaterThan(accent.r)
    expect(theme.shade).toBeLessThan(0)
    expect(extract(() => [254, 254, 254, 255]).shade).toBeGreaterThan(0)
  })

  it('keeps a pastel softer than a vivid cover without clipping controls to the same color', () => {
    const pastel = createThemeVariants({ r: 200, g: 218, b: 240 }).natural
    const vivid = createThemeVariants({ r: 10, g: 90, b: 255 }).natural
    expect(chroma(toLab(read(pastel.accent)))).toBeLessThan(chroma(toLab(read(vivid.accent))))
    expect(luminance(read(vivid.accentSoft))).toBeGreaterThan(luminance(read(vivid.accent)))
  })

  it('maps out-of-gamut tones by reducing chroma while retaining lightness and hue', () => {
    const source = toLab({ r: 240, g: 22, b: 28 })
    const mapped = toLab(tone(source, 0.8, 0.4))
    expect(mapped.l).toBeCloseTo(0.8, 2)
    expect(chroma(mapped)).toBeLessThan(0.4)
    expect(Math.atan2(mapped.b, mapped.a)).toBeCloseTo(Math.atan2(source.b, source.a), 1)
  })
})
