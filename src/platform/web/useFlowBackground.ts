import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import type { ActiveMix } from '../../core/audio/smart-mix'
import {
  blendFlowCovers,
  coverProgress,
  createFlowMotion,
  type FlowSignal,
} from '../../core/motion/flow'
import type { PlaybackResourcePressure } from '../../core/playback/resource-budget'
import { createFlowRenderer, type FlowAppearance, type FlowRenderer } from './flow-renderer'
import { listenMediaQuery } from './media-query'
import { isReducedMotion, onReducedMotionChange } from './reduced-motion'

export interface FlowOptions extends FlowAppearance {
  cover: Uint8Array
  trackId: string
  playing: boolean
  speed: number
  intensity: number
  audio: FlowSignal
  pressure: PlaybackResourcePressure
  mix: ActiveMix | null
}

export function useFlowBackground(options: Readonly<FlowOptions>) {
  const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
  const ready = ref(false)
  const unavailable = ref(false)
  const motion = createFlowMotion(options.trackId)
  const listeners: (() => void)[] = []
  let renderer: FlowRenderer | null = null
  let previous: Uint8Array | null = null
  let current: Uint8Array | null = null
  let amount = 1
  let elapsed = 0
  let transitionMix: ActiveMix | null = null
  let frame = 0
  let last: number | null = null
  let still = false
  let dirty = true

  function stop(): void {
    if (frame) window.cancelAnimationFrame(frame)
    last = null
    frame = 0
  }

  function release(): void {
    stop()
    renderer?.dispose()
    renderer = null
    ready.value = false
  }

  function schedule(): void {
    if (!renderer || document.hidden || frame) return
    frame = window.requestAnimationFrame(draw)
  }

  function refresh(): void {
    dirty = true
    schedule()
  }

  function resize(): void {
    const element = canvas.value
    if (!element) return
    const { clientWidth: width, clientHeight: height } = element
    const longest = Math.max(width, height, 1)
    const limit = options.pressure === 'normal' ? (width < 720 ? 384 : 576) : 256
    const scale = Math.min(1, limit / longest)
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (element.width !== w) element.width = w
    if (element.height !== h) element.height = h
  }

  function draw(now: number): void {
    frame = 0
    if (!renderer || document.hidden) return
    const fps = options.pressure === 'normal' ? 30 : options.pressure === 'buffering' ? 12 : 20
    const delta = last === null ? 0 : now - last
    if (!dirty && delta < 1000 / fps - 1) return schedule()
    last = now
    const dt = Math.min(0.12, Math.max(0, delta / 1000))
    if (dirty) resize()
    dirty = false
    if (amount < 1) {
      elapsed += dt
      // 只跟随触发本次换图的混音，避免下一次切歌的起始增益重置当前过渡。
      const mix = options.playing && transitionMix === options.mix ? transitionMix : null
      // 封面延迟到达或混音中途停止时，限制追赶速度，避免单帧跳到混音末尾。
      const target = coverProgress(elapsed, mix)
      amount = still ? 1 : Math.max(amount, Math.min(target, amount + dt * 1.8))
      if (amount === 1) {
        previous = current
        transitionMix = null
      }
    }
    let moving = false
    if (still) motion.advance(0, 0, 0, options.audio)
    else if (options.playing) {
      motion.advance(dt, options.speed, options.intensity, options.audio)
      moving = true
    } else moving = motion.settle(dt)
    renderer.draw(motion.state, options, amount)
    ready.value = true
    if (moving || amount < 1) schedule()
    else last = null
  }

  function upload(): void {
    if (!renderer || !previous || !current) return
    try {
      renderer.upload(previous, current)
      refresh()
    } catch {
      release()
      unavailable.value = true
    }
  }

  function initialize(): void {
    if (!canvas.value) return
    try {
      renderer = createFlowRenderer(canvas.value)
    } catch {
      renderer = null
    }
    unavailable.value = !renderer
    upload()
  }

  watch(
    () => options.cover,
    (cover) => {
      const first = !current
      previous = previous && current ? blendFlowCovers(previous, current, amount) : cover
      current = cover
      amount = first || still ? 1 : 0
      elapsed = 0
      transitionMix = amount === 0 ? options.mix : null
      upload()
    },
    { immediate: true },
  )

  watch(
    () => [
      options.playing,
      options.pressure,
      options.speed,
      options.intensity,
      options.blur,
      options.saturation,
      options.texture,
      options.brightness,
      options.mix,
    ],
    refresh,
  )

  onMounted(() => {
    const element = canvas.value
    if (
      !element ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    )
      return
    const contrast = window.matchMedia?.('(prefers-contrast: more)')
    const updateMotion = (): void => {
      still = isReducedMotion() || Boolean(contrast?.matches)
      refresh()
    }
    const visibility = (): void => {
      if (document.hidden) stop()
      else refresh()
    }
    const lost = (event: Event): void => {
      event.preventDefault()
      release()
      unavailable.value = true
    }
    updateMotion()
    if (contrast) listeners.push(listenMediaQuery(contrast, updateMotion))
    listeners.push(onReducedMotionChange(updateMotion))
    document.addEventListener('visibilitychange', visibility)
    element.addEventListener('webglcontextlost', lost)
    element.addEventListener('webglcontextrestored', initialize)
    listeners.push(
      () => document.removeEventListener('visibilitychange', visibility),
      () => element.removeEventListener('webglcontextlost', lost),
      () => element.removeEventListener('webglcontextrestored', initialize),
    )
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(refresh)
      observer.observe(element)
      listeners.push(() => observer.disconnect())
    } else {
      window.addEventListener('resize', refresh)
      listeners.push(() => window.removeEventListener('resize', refresh))
    }
    initialize()
  })

  onBeforeUnmount(() => {
    listeners.forEach((detach) => detach())
    release()
  })

  return { ready, unavailable }
}
