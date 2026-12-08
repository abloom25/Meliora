import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { SleepBoundary } from '../core/types'

export interface UseSleepTimerOptions {
  activeBoundary: Ref<SleepBoundary | null>
  setActiveBoundary: (mode: SleepBoundary | null) => void
  onPause: () => void
  onShowNotice: (msg: string) => void
}

export function useSleepTimer(options: UseSleepTimerOptions) {
  const { activeBoundary, setActiveBoundary, onPause, onShowNotice } = options

  const sleepTimerMinutes = ref(0)
  // 倒计时期间只记录选择。到点后才交给播放器，前面的歌曲仍正常续播。
  const pendingBoundary = ref<SleepBoundary | null>(null)
  const sleepBoundary = computed(() =>
    sleepTimerMinutes.value ? pendingBoundary.value : activeBoundary.value,
  )
  const sleepTimerRemaining = ref(0)

  let sleepTimerId = 0
  let sleepTimerEndsAt = 0

  function formatSleepTimerRemaining(seconds: number) {
    if (seconds <= 0) return '关闭'
    return `倒计时剩余 ${Math.ceil(seconds / 60)} 分钟`
  }

  function clearSleepTimer() {
    window.clearTimeout(sleepTimerId)
    sleepTimerId = 0
    sleepTimerEndsAt = 0
    sleepTimerRemaining.value = 0
    sleepTimerMinutes.value = 0
    pendingBoundary.value = null
  }

  function tickSleepTimer() {
    if (!sleepTimerEndsAt) return
    const remaining = Math.max(0, Math.ceil((sleepTimerEndsAt - Date.now()) / 1000))
    sleepTimerRemaining.value = remaining
    if (remaining <= 0) {
      const mode = pendingBoundary.value
      clearSleepTimer()
      if (mode) {
        setActiveBoundary(mode)
        onShowNotice(mode === 'track' ? '时间已到，听完本曲后停止' : '时间已到，听完本专辑后停止')
      } else {
        onPause()
        onShowNotice('定时关闭已完成')
      }
      return
    }
    sleepTimerId = window.setTimeout(tickSleepTimer, 1000)
  }

  // 后台标签页里 1s 链式 setTimeout 会被浏览器节流（最长可延迟约 1 分钟），
  // 回到前台时立即校验 endsAt，已过期则直接走 tick 的到期分支，不等下一次 tick。
  function handleVisibilityChange() {
    if (document.hidden || !sleepTimerEndsAt) return
    if (Date.now() >= sleepTimerEndsAt) tickSleepTimer()
  }

  function setSleepTimer(minutes: number) {
    const mode = sleepBoundary.value
    clearSleepTimer()
    if (!minutes) {
      if (activeBoundary.value !== mode) setActiveBoundary(mode)
      onShowNotice('倒计时已关闭')
      return
    }
    if (activeBoundary.value) setActiveBoundary(null)
    pendingBoundary.value = mode
    sleepTimerMinutes.value = minutes
    sleepTimerEndsAt = Date.now() + minutes * 60 * 1000
    sleepTimerRemaining.value = minutes * 60
    onShowNotice(`已设置 ${minutes} 分钟倒计时`)
    tickSleepTimer()
  }

  function setSleepBoundary(mode: SleepBoundary | null) {
    if (sleepTimerMinutes.value) pendingBoundary.value = mode
    else setActiveBoundary(mode)
  }

  function cancelSleepTimer() {
    clearSleepTimer()
    if (activeBoundary.value) setActiveBoundary(null)
    onShowNotice('定时关闭已取消')
  }
  // The playing tab can also arm a boundary while this tab is following it.
  watch(
    activeBoundary,
    (mode) => {
      if (mode && sleepTimerMinutes.value) clearSleepTimer()
    },
    { flush: 'sync' },
  )

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    clearSleepTimer()
  })

  return {
    sleepTimerMinutes,
    sleepBoundary,
    setSleepBoundary,
    sleepTimerRemaining,
    formatSleepTimerRemaining,
    cancelSleepTimer,
    setSleepTimer,
  }
}
