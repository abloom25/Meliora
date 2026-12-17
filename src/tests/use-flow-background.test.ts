import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FlowBackground from '../components/FlowBackground.vue'
import { FLOW_SIZE } from '../core/theme/flow-cover'
import { createFlowRenderer } from '../platform/web/flow-renderer'
import type { FlowOptions } from '../platform/web/useFlowBackground'

vi.mock('../platform/web/flow-renderer', () => ({ createFlowRenderer: vi.fn() }))

const props: FlowOptions = {
  trackId: 'first',
  cover: new Uint8Array(FLOW_SIZE ** 2 * 8).fill(20),
  audio: { level: 0, sustain: 0, bands: [] },
  playing: false,
  intensity: 0.28,
  speed: 1,
  pressure: 'normal',
  mix: null,
  blur: 90,
  texture: 0.3,
  saturation: 1.15,
  brightness: 1,
}
const renderer = { draw: vi.fn(), upload: vi.fn(), dispose: vi.fn() }
const queue = new Map<number, FrameRequestCallback>()
let id = 0
async function tick(now: number): Promise<void> {
  const callbacks = Array.from(queue.values())
  queue.clear()
  callbacks.forEach((callback) => callback(now))
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(createFlowRenderer).mockReturnValue(renderer)
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    queue.set(++id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((key) => {
    queue.delete(key)
  })
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  queue.clear()
  vi.restoreAllMocks()
})

describe('flow background lifecycle', () => {
  it('draws paused artwork once, runs only while visible, and detaches on unmount', async () => {
    const wrapper = mount(FlowBackground, { props })
    try {
      await tick(0)
      expect(wrapper.classes()).toContain('ready')
      expect(queue.size).toBe(0)
      await wrapper.setProps({ playing: true })
      await tick(50)
      await tick(90)
      expect(renderer.draw).toHaveBeenCalledTimes(3)
      expect(queue.size).toBe(1)
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      expect(queue.size).toBe(0)
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await tick(2000)
      expect(queue.size).toBe(1)
      expect(renderer.upload).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
    document.dispatchEvent(new Event('visibilitychange'))
    expect(queue.size).toBe(0)
    expect(renderer.dispose).toHaveBeenCalledOnce()
  })

  it('respects contrast preferences and updates the texture without starting a loop', async () => {
    const original = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...original(query),
      matches: true,
    }))
    const wrapper = mount(FlowBackground, { props: { ...props, playing: true } })
    try {
      await tick(0)
      await wrapper.setProps({ cover: props.cover.slice().fill(100) })
      await tick(80)
      expect(renderer.draw.mock.lastCall?.[2]).toBe(1)
      expect(queue.size).toBe(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('falls back on context loss and re-uploads the current cover when restored', async () => {
    const wrapper = mount(FlowBackground, { props })
    try {
      await tick(0)
      await wrapper.trigger('webglcontextlost')
      expect(wrapper.classes()).not.toContain('ready')
      expect(queue.size).toBe(0)
      const next = props.cover.slice().fill(25)
      await wrapper.setProps({ cover: next })
      await wrapper.trigger('webglcontextrestored')
      await tick(40)
      const [previous, current] = renderer.upload.mock.lastCall as [Uint8Array, Uint8Array]
      expect(previous.slice(0, props.cover.length)).toEqual(props.cover)
      expect(current.slice(0, next.length)).toEqual(next)
      expect(wrapper.classes()).toContain('ready')
      for (let frame = 1; frame <= 14; frame++) await tick(40 + frame * 100)
      expect(renderer.draw.mock.lastCall?.[2]).toBe(1)
      expect(queue.size).toBe(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps the classic background when no WebGL context is available', async () => {
    vi.mocked(createFlowRenderer).mockReturnValueOnce(null)
    const wrapper = mount(FlowBackground, { props })
    await tick(0)
    expect(wrapper.classes()).not.toContain('ready')
    expect(renderer.draw).not.toHaveBeenCalled()
    expect(queue.size).toBe(0)
    wrapper.unmount()
  })

  it('catches up gradually when artwork arrives late and the mix finishes early', async () => {
    const mix = {
      outgoing: 'A',
      incoming: 'B',
      outgoingPosition: 0.99,
      incomingGain: 0.8,
      outgoingGain: 0.2,
    }
    const wrapper = mount(FlowBackground, { props: { ...props, playing: true } })
    const progress = (): number => renderer.draw.mock.lastCall?.[2]
    try {
      await tick(0)
      await wrapper.setProps({ mix, cover: props.cover.slice().fill(40) })
      await tick(50)
      expect(progress()).toBeGreaterThan(0)
      expect(progress()).toBeLessThan(0.1)
      for (let i = 2; i <= 12; i++) await tick(i * 50)
      expect(progress()).toBeCloseTo(0.8)
      await wrapper.setProps({ mix: null })
      await tick(650)
      expect(progress()).toBeGreaterThanOrEqual(0.8)
      for (let i = 14; i <= 28; i++) await tick(i * 50)
      expect(progress()).toBe(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('continues the same wave without resetting the clock on an album track change', async () => {
    const wrapper = mount(FlowBackground, { props: { ...props, playing: true } })
    try {
      await tick(0)
      const start = renderer.draw.mock.lastCall?.[0].time
      await wrapper.setProps({ trackId: 'second' })
      await tick(100)
      expect(renderer.upload).toHaveBeenCalledTimes(1)
      expect(renderer.draw.mock.lastCall?.[0].time).toBeCloseTo(start + 0.1)
      expect(renderer.draw.mock.lastCall?.[2]).toBe(1)
    } finally {
      wrapper.unmount()
    }
  })
})
