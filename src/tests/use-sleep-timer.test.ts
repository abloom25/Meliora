import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useSleepTimer } from '../composables/useSleepTimer'
import type { SleepBoundary } from '../core/types'

function mountSleepTimer() {
  const onPause = vi.fn()
  const onShowNotice = vi.fn()
  const activeBoundary = ref<SleepBoundary | null>(null)
  const setActiveBoundary = (mode: SleepBoundary | null) => {
    activeBoundary.value = mode
  }
  const Harness = defineComponent({
    setup() {
      const timer = useSleepTimer({ onPause, onShowNotice, activeBoundary, setActiveBoundary })
      return { timer }
    },
    render() {
      return h('div', { id: 'harness' })
    },
  })
  const wrapper = mount(Harness)
  const timer = wrapper.vm.timer as ReturnType<typeof useSleepTimer>
  return { wrapper, timer, onPause, onShowNotice, activeBoundary }
}

function setDocumentHidden(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
}

describe('useSleepTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('stops playback when the timer expires on schedule', () => {
    setDocumentHidden(false)
    const { timer, onPause, onShowNotice } = mountSleepTimer()
    timer.setSleepTimer(15)

    vi.advanceTimersByTime(15 * 60 * 1000)

    expect(onPause).toHaveBeenCalledTimes(1)
    expect(onShowNotice).toHaveBeenLastCalledWith('定时关闭已完成')
    expect(timer.sleepTimerRemaining.value).toBe(0)
  })

  it.each(['track', 'album'] as const)(
    'waits until the deadline to arm the %s boundary',
    (mode) => {
      const { timer, activeBoundary, onPause, wrapper } = mountSleepTimer()
      timer.setSleepTimer(5)
      vi.advanceTimersByTime(60000)
      timer.setSleepBoundary(mode)
      expect(timer.sleepTimerRemaining.value).toBe(240)
      expect(timer.sleepBoundary.value).toBe(mode)
      vi.advanceTimersByTime(239999)
      expect(activeBoundary.value).toBeNull()
      vi.advanceTimersByTime(1)
      expect(activeBoundary.value).toBe(mode)
      expect(onPause).not.toHaveBeenCalled()
      activeBoundary.value = null
      expect(timer.sleepBoundary.value).toBeNull()
      wrapper.unmount()
    },
  )

  it('keeps the selected boundary when enabling, changing or disabling the countdown', () => {
    const { timer, activeBoundary, onPause, wrapper } = mountSleepTimer()
    timer.setSleepBoundary('track')
    expect(activeBoundary.value).toBe('track')
    timer.setSleepTimer(5)
    expect(activeBoundary.value).toBeNull()
    timer.setSleepTimer(10)
    vi.advanceTimersByTime(5 * 60000)
    expect(activeBoundary.value).toBeNull()
    timer.setSleepBoundary('album')
    timer.setSleepTimer(0)
    expect(activeBoundary.value).toBe('album')
    timer.setSleepBoundary(null)
    vi.advanceTimersByTime(5 * 60000)
    expect(activeBoundary.value).toBeNull()
    expect(onPause).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('can switch back to pausing at the original deadline', () => {
    const { timer, activeBoundary, onPause, wrapper } = mountSleepTimer()
    timer.setSleepTimer(5)
    timer.setSleepBoundary('track')
    vi.advanceTimersByTime(2 * 60000)
    timer.setSleepBoundary(null)
    vi.advanceTimersByTime(3 * 60000)
    expect(onPause).toHaveBeenCalledOnce()
    expect(activeBoundary.value).toBeNull()
    wrapper.unmount()
  })

  it.each([false, true])('cancels the combined timer even after the deadline: %s', (expired) => {
    const { timer, activeBoundary, onPause, wrapper } = mountSleepTimer()
    timer.setSleepTimer(5)
    timer.setSleepBoundary('track')
    if (expired) vi.advanceTimersByTime(300000)
    timer.cancelSleepTimer()
    vi.advanceTimersByTime(300000)
    expect(timer.sleepTimerMinutes.value).toBe(0)
    expect(timer.sleepBoundary.value).toBeNull()
    expect(activeBoundary.value).toBeNull()
    expect(onPause).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('stops immediately on visibilitychange when the deadline passed while throttled in background', () => {
    setDocumentHidden(false)
    const { timer, onPause, onShowNotice } = mountSleepTimer()
    timer.setSleepTimer(15)

    // 模拟后台节流：系统时间已过到点，但链式 setTimeout 一次都没触发
    vi.setSystemTime(Date.now() + 15 * 60 * 1000 + 5000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(onPause).toHaveBeenCalledTimes(1)
    expect(onShowNotice).toHaveBeenLastCalledWith('定时关闭已完成')
    expect(timer.sleepTimerMinutes.value).toBe(0)
    expect(timer.sleepTimerRemaining.value).toBe(0)
  })

  it('does not stop on visibilitychange before the deadline', () => {
    setDocumentHidden(false)
    const { timer, onPause } = mountSleepTimer()
    timer.setSleepTimer(15)

    vi.setSystemTime(Date.now() + 60 * 1000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(onPause).not.toHaveBeenCalled()
    expect(timer.sleepTimerRemaining.value).toBeGreaterThan(0)
  })

  it('ignores visibilitychange while the document is still hidden', () => {
    setDocumentHidden(true)
    const { timer, onPause } = mountSleepTimer()
    timer.setSleepTimer(15)

    vi.setSystemTime(Date.now() + 20 * 60 * 1000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(onPause).not.toHaveBeenCalled()
  })

  it('removes the visibilitychange listener on unmount', () => {
    setDocumentHidden(false)
    const { wrapper, timer, onPause } = mountSleepTimer()
    timer.setSleepTimer(15)
    wrapper.unmount()

    vi.setSystemTime(Date.now() + 20 * 60 * 1000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(onPause).not.toHaveBeenCalled()
  })
})
