import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { createThemeVariants, type ThemeColor, type ThemeVariants } from '../core/theme/palette'
import { isReducedMotion, onReducedMotionChange } from '../platform/web/reduced-motion'

const DEFAULT_THEMES = createThemeVariants({ r: 129, g: 216, b: 208 })

const COLOR_ROLES = ['accent', 'accentSoft', 'secondary', 'ambient', 'glow', 'onAccent'] as const
const supportsCssProperty = typeof CSS !== 'undefined' && 'registerProperty' in CSS

// 老浏览器只在切歌时解析一次 RGB，打断动画时从当前显示值继续。
function interpolate(from: ThemeColor, to: ThemeColor): (progress: number) => ThemeColor {
  const channels = (value: string) => value.match(/\d+/g)!.map(Number)
  const colors = COLOR_ROLES.map((role) => ({
    role,
    start: channels(from[role]),
    end: channels(to[role]),
  }))
  return (progress) => {
    const theme = { ...to, shade: from.shade + (to.shade - from.shade) * progress }
    for (const { role, start, end } of colors) {
      const values = start.map((value, i) => Math.round(value + (end[i]! - value) * progress))
      theme[role] = `rgb(${values.join(' ')})`
      if (role === 'accent') theme.rgb = values.join(', ')
    }
    return theme
  }
}

export function useThemeAccent() {
  const themeVariants = shallowRef(DEFAULT_THEMES)
  const theme = shallowRef(DEFAULT_THEMES.balanced)
  let target = theme.value
  let frame = 0
  // 传送到 body 的弹层也使用主色。离开播放器时恢复站点原有的根变量。
  const root = typeof document === 'undefined' ? null : document.documentElement.style
  const previousAccent = root?.getPropertyValue('--accent') ?? ''
  const previousSoft = root?.getPropertyValue('--accent-soft') ?? ''

  function publish(next: ThemeColor): void {
    theme.value = next
    root?.setProperty('--accent', next.accent)
    root?.setProperty('--accent-soft', next.accentSoft)
  }

  function stopAnimation(): void {
    if (frame) window.cancelAnimationFrame(frame)
    frame = 0
  }

  function transitionTo(next: ThemeColor): void {
    if (target === next) return
    target = next
    stopAnimation()
    if (supportsCssProperty || isReducedMotion() || typeof window === 'undefined') {
      publish(next)
      return
    }
    const sample = interpolate(theme.value, next)
    const startedAt = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - startedAt) / 720))
      publish(t === 1 ? next : sample(1 - (1 - t) ** 3))
      frame = t < 1 ? window.requestAnimationFrame(step) : 0
    }
    frame = window.requestAnimationFrame(step)
  }

  // 页面基色只随封面更新。按钮可独立使用同一张封面的其他色板。
  watch(() => themeVariants.value.balanced, transitionTo)
  const unsubscribe = onReducedMotionChange((reduced) => {
    if (!reduced || !frame) return
    stopAnimation()
    publish(target)
  })

  onBeforeUnmount(() => {
    unsubscribe()
    stopAnimation()
    root?.setProperty('--accent', previousAccent)
    root?.setProperty('--accent-soft', previousSoft)
  })

  return {
    theme,
    themeVariants,
    applyTheme(next: ThemeVariants) {
      themeVariants.value = next
    },
    resetTheme() {
      themeVariants.value = DEFAULT_THEMES
    },
    cssTransitionSupported: supportsCssProperty,
  }
}
