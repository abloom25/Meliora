import { createBeatVisualRenderer } from '../platform/web/beat-visuals'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { storeToRefs } from 'pinia'
import { usePlayerStore } from '../stores/player'
import type { SleepBoundary, Track } from '../core/types'
import { trackExcerpt, type TrackExcerpt } from '../core/library/track-share'
import { usePlaybackLoudness } from './usePlaybackLoudness'
import type { AudioChannel } from '../core/audio/backend'
import type { PlaybackDebug, DebugTab } from '../core/analysis/player-debug'
import { createPlaybackClock } from '../platform/web/playback-clock'
import type { BeatPreloadTarget } from '../core/analysis/beat-timeline'
import { shouldUseIOSBackgroundSafeAudio } from '../platform/web/browser'
import { createWebAudioBackend } from '../platform/web/audio-backend'
import { createAlbumClock } from '../platform/web/album-clock'
import { hasHandoffBuffer } from '../platform/web/audio-buffer'
import {
  describePlaybackFailure,
  resolveFailureAction,
  type PlaybackFailureReason,
} from '../core/audio/failure'
import { previousMeansRestart, resolveSeek } from '../core/audio/timeline'
import { equalPowerGains, type MixTransition } from '../core/audio/smart-mix'
import { createAutoTransitionScheduler } from '../platform/web/auto-transition-scheduler'
import { useBeatAnalyser } from '../platform/web/useBeatAnalyser'
import { useEqualizer } from './useEqualizer'
import { usePreloadPool, preloadCover, type PreloadDirection } from './usePreloadPool'
import { FADE_IN_DURATION_MS, FADE_OUT_DURATION_MS } from '../core/audio/fade'
import { createAudioGain } from '../platform/web/audio-gain'
import { createPlaybackTransition } from '../platform/web/playback-transition'
import { createMediaSession } from '../platform/web/media-session'
import { readPlaybackChannel, useAudioPreloadDebug } from '../platform/web/useAudioPreloadDebug'
import { useListeningStats } from '../platform/web/useListeningStats'
import { createPlaybackRecovery } from '../platform/web/playback-recovery'
import { usePlaybackBudget } from '../platform/web/usePlaybackBudget'
import { createPlaybackCoordinator } from '../platform/web/playback-coordinator'
import { refreshListeningHistory } from '../platform/web/listening-history'
import { usePlaybackPreferences } from '../platform/web/usePlaybackPreferences'
import { createPlaybackSync } from '../platform/web/playback-sync'
import { createPlaybackWatchdog } from '../platform/web/playback-watchdog'

export interface UseAudioPlayerOptions {
  isAlbumSuccessor?: (from: Track, to: Track) => boolean
  albumKey?: (track: Track) => string | undefined
  sleepBoundary?: Ref<SleepBoundary | null>
  showNotice?: (message: string) => void
  /** Only observe diagnostic data while its panel is visible. */
  debugEnabled?: Readonly<Ref<boolean>>
  debugTab?: Readonly<Ref<DebugTab>>
  /**
   * 可选：返回需要每帧同步 `--beat-level` CSS 变量的目标节点列表。
   * 由节拍渲染适配器消费，与分析器的采样逻辑分离。
   */
  getBeatTargets?: () => readonly (HTMLElement | null | undefined)[]
  /**
   * 可选：返回队列小频谱 meter 节点(`--spectrum-level-N` 写入目标)。
   * 由节拍渲染适配器消费，与分析器的采样逻辑分离。
   */
  getSpectrumTargets?: () => readonly (HTMLElement | null | undefined)[]
}

export function useAudioPlayer(options: UseAudioPlayerOptions = {}) {
  const store = usePlayerStore()
  const { currentTrack, isPlaying, currentTime, duration, settings } = storeToRefs(store)
  usePlaybackPreferences(settings)
  const followingTab = ref(false)
  const detachedTabPosition = ref<number | null>(null)
  const localPlaying = computed(() => isPlaying.value && !followingTab.value)
  const sleepBoundary = options.sleepBoundary ?? ref<SleepBoundary | null>(null)
  const excerpt = shallowRef<TrackExcerpt | null>(null)
  let excerptAlarm: number | undefined
  let sourceGain: (source: string) => number = () => 1
  let tabSync: ReturnType<typeof createPlaybackSync> | null = null
  const debugEnabled = computed(() => import.meta.env.DEV && options.debugEnabled?.value === true)
  if (!['basic', 'liora'].includes(settings.value.beatAnalysisMode))
    settings.value.beatAnalysisMode = 'basic'
  const debugFor = (...tabs: DebugTab[]) =>
    computed(
      () => debugEnabled.value && (!options.debugTab || tabs.includes(options.debugTab.value)),
    )
  const iosBackgroundSafeAudio = shouldUseIOSBackgroundSafeAudio()
  const backend = createWebAudioBackend({
    backgroundSafe: iosBackgroundSafeAudio,
    initialVolume: settings.value.volume,
    sourceGain: (source) => sourceGain(source),
    // 跨源素材被 Web Audio 拒绝后频谱不可用,队列小频谱要回退成序号
    onSpectrumLost: () => {
      spectrumAvailable.value = false
    },
  })
  const channels = backend.channels()
  const transitionStatus = ref('')
  const lastTransition = ref('')
  const albumClock = createAlbumClock(
    (from, to, mix) => autoTransition.boundary(from, to, mix),
    (element) => autoTransition.ended(element),
    undefined,
    {
      sourceGain: (source) => sourceGain(source),
      status: (value) => {
        transitionStatus.value = value
      },
      mixProgress: (progress) => {
        if (!store.activeMix) return
        const gains = equalPowerGains(progress)
        store.activeMix.incomingGain = gains.incoming
        store.activeMix.outgoingGain = gains.outgoing
        if (progress === 1 && retiringChannel) finishOutgoing(retiringChannel)
      },
    },
  )
  const transition = createPlaybackTransition()
  const { cancelGainAnimation, clearGainAnimationFrames, crossfadePlayers, fadePlayer } =
    createAudioGain()
  let playbackVersion = 0
  let allowInterruptedStart = false
  let disposed = false
  let committingSwitch = false
  let retiringChannel: AudioChannel | null = null
  let pendingStart: { channel: AudioChannel; fail: (error: unknown) => void } | null = null
  const pendingPlayerTimeouts = new Set<number>()
  let beatAnalysisDegraded = false
  // iOS 后台安全模式或 CORS 降级后没有节拍分析:队列小频谱应回退显示序号,
  // 而不是一排静止的柱子
  const spectrumAvailable = ref(!iosBackgroundSafeAudio)
  let degradationWarned = false
  const waitingChannels = new Set<AudioChannel>()
  const playbackClock = createPlaybackClock({
    backend,
    albumPosition: albumClock.position,
    remote: () => (followingTab.value ? (tabSync?.read() ?? null) : null),
    detachedPosition: () => detachedTabPosition.value,
    playing: () => isPlaying.value,
    localPlaying: () => localPlaying.value,
    waiting: waitingChannels,
  })
  const coordination = createPlaybackCoordinator({
    onLost() {
      listening.flush()
      pauseLocal()
      preloadMessage.value = '已在另一个页面播放'
    },
    onClaim: refreshListeningHistory,
  })
  coordination.setEnabled(settings.value.tabCoordination)
  store.setPlaybackSessionGuard(coordination.canPersist)
  let recoveryPosition: number | null = null
  let recoveryAttempt = 0
  let waitingTimeout: number | undefined
  const recovery = createPlaybackRecovery({
    retry: retryCurrentAudio,
    onPhase(phase) {
      if (phase === 'idle') {
        if (store.errorMessage.startsWith('网络')) store.errorMessage = ''
      } else if (phase === 'exhausted') {
        recoveryAttempt += 1
        backend.active().pause()
        isPlaying.value = false
        stopBeatAnalysis()
        store.errorMessage = '网络暂时无法恢复，已保留进度，点击播放可重试'
      } else {
        store.errorMessage =
          phase === 'offline' ? '网络已断开，连接恢复后继续播放' : '网络暂时中断，正在尝试恢复播放'
      }
    },
  })
  const progressWatchdog = createPlaybackWatchdog({
    read: () => {
      if (
        disposed ||
        !localPlaying.value ||
        detachedTabPosition.value !== null ||
        recovery.active()
      )
        return null
      const channel = backend.active()
      // The waiting-event recovery already owns its own deadline.
      if (!channel.source() || waitingChannels.has(channel)) return null
      return {
        identity: `${playbackVersion}:${channel.id}:${channel.source()}`,
        position: playbackClock.displayTime(channel),
        ended: channel.ended() && !albumClock.owns(backend.elementOf(channel)),
      }
    },
    onStall: (reload) => {
      const channel = backend.active()
      if (reload || channel.failed()) {
        handleRecoverableFailure(channel, 'network')
        return
      }
      // Keep the native buffer on the first attempt; do not wait on another stuck promise.
      const version = playbackVersion
      void channel.play().catch((error: unknown) => {
        if (!disposed && version === playbackVersion && channel === backend.active())
          handleRecoverableFailure(channel, channel.classifyFailure(error))
      })
    },
  })
  watch(localPlaying, (playing) => (playing ? progressWatchdog.start() : progressWatchdog.stop()))

  function schedulePlayerTimeout(callback: () => void, delay: number): number {
    const version = playbackVersion
    const handle = window.setTimeout(() => {
      pendingPlayerTimeouts.delete(handle)
      if (!disposed && version === playbackVersion) callback()
    }, delay)
    pendingPlayerTimeouts.add(handle)
    return handle
  }

  function mountActiveAudioForIOS() {
    backend.prepareActive()
  }

  const { bindFilters: bindEqFilters } = useEqualizer({ settings })
  const beatVisuals = createBeatVisualRenderer(options)
  const listening = useListeningStats({
    canRecord: coordination.owns,
    track: currentTrack,
    players: channels.map((channel) => backend.elementOf(channel)),
    getActiveAudio: () => backend.elementOf(backend.active()),
    isPlaying,
  })
  const adjacentBeatTargets = shallowRef<readonly BeatPreloadTarget[]>([])
  const budget = usePlaybackBudget({
    enabled: computed(() => settings.value.adaptivePerformance),
    playing: localPlaying,
    source: computed(() => currentTrack.value?.audioUrl ?? ''),
    getActiveAudio: () => backend.elementOf(backend.active()),
    subscribe: playbackClock.subscribe,
  })
  const {
    beatLevel,
    spectrumLevels,
    startBeatAnalysis,
    albumOutput,
    stopBeatAnalysis,
    preanalysis,
    resetBeatTracking,
    debugSnapshot,
  } = useBeatAnalyser({
    smartMixEnabled: computed(
      () =>
        settings.value.autoTransitionMode === 'smart-mix' &&
        settings.value.preloadNextTrack &&
        !followingTab.value &&
        detachedTabPosition.value === null &&
        backend.supportsOverlap(),
    ),
    resourcePressure: budget.pressure,
    visualIntervalMs: budget.visualIntervalMs,
    observeVisualFrame: budget.observeFrame,
    track: currentTrack,
    // 频谱要真实元素,这是 Web 后端的专有出口
    players: channels.map((channel) => backend.elementOf(channel)),
    getActiveAudio: () => backend.elementOf(backend.active()),
    isPlaying: localPlaying,
    debugEnabled: debugFor('beat'),
    schedulerDebugEnabled: debugFor('beat', 'preload'),
    mode: computed(() => settings.value.beatAnalysisMode),
    onModelUnavailable: () => {
      if (settings.value.beatAnalysisMode === 'liora') settings.value.beatAnalysisMode = 'basic'
    },
    beatFlashRate: computed(() => settings.value.beatFlashRate),
    lioraStyle: computed(() => settings.value.lioraStyle),
    beatVisualDelay: computed(() => settings.value.beatVisualDelay),
    source: computed(() => currentTrack.value?.audioUrl ?? ''),
    durationSeconds: duration,
    adjacent: adjacentBeatTargets,
    preloadEnabled: computed(
      () =>
        settings.value.preloadNextTrack &&
        !followingTab.value &&
        detachedTabPosition.value === null,
    ),
    enabled: computed(
      () =>
        settings.value.beatFlash &&
        !followingTab.value &&
        !iosBackgroundSafeAudio &&
        spectrumAvailable.value,
    ),
    unavailableReason: computed(() =>
      iosBackgroundSafeAudio
        ? '此设备使用后台播放兼容模式，暂不支持背景预分析'
        : !spectrumAvailable.value
          ? '当前音源无法读取音频数据，背景预分析暂不可用'
          : null,
    ),
    onBeat: beatVisuals.renderBeat,
    onSpectrum: beatVisuals.renderSpectrum,
    onEqFiltersReady: bindEqFilters,
    onTainted: (audio) => {
      albumClock.reset()
      backend.degradeForTaint(audio)
      playbackClock.notify()
      degradeBeatAnalysis()
    },
  })

  const {
    preloadSlots,
    preloadMessage,
    markTrackFailed,
    clearFailedTrack,
    isTrackFailed,
    predictNextTrack,
    clearPreloads,
    pruneRemovedTracks,
    reconcileSpare,
    resetSlotChannels,
    clearSlot,
    detachSlot,
    promoteSlot,
    clearPreloadMessage,
    findSlotByTrack,
    slotCanStart,
    loadSlot,
    scheduleAdjacentPreload,
    refreshTargets,
  } = usePreloadPool({
    backend,
    store,
    resourcePressure: budget.pressure,
    settings: computed(() =>
      followingTab.value || detachedTabPosition.value !== null
        ? { ...settings.value, preloadNextTrack: false }
        : settings.value,
    ),
    transitionInProgress: () => transition.isPreparing() || retiringChannel !== null,
    isChannelProtected: (channel) => channel === retiringChannel,
    onTargetsChanged: (targets) => {
      adjacentBeatTargets.value = targets
    },
  })

  sourceGain = usePlaybackLoudness({
    mode: () => settings.value.loudnessMode,
    tracks: () => store.tracks,
    albumKey: (track) => options.albumKey?.(track),
    current: currentTrack,
    duration,
    playing: localPlaying,
    adjacent: adjacentBeatTargets,
    refresh: () => {
      backend.setMasterVolume(settings.value.volume)
      albumClock.setVolume(settings.value.volume)
    },
  })

  function sameAlbum(from: Track, to: Track) {
    const group = options.albumKey?.(from)
    return options.isAlbumSuccessor?.(from, to) || (!!group && group === options.albumKey?.(to))
  }
  function albumTimerNext() {
    const track = currentTrack.value
    if (!track || store.currentIndex < 0) return null
    for (let index = store.currentIndex + 1; index < store.queue.length; index++) {
      const target = store.queue[index]!
      if (!sameAlbum(track, target)) break
      if (!isTrackFailed(target.id)) return target
    }
    return null
  }
  function stopAtTrackEnd() {
    return sleepBoundary.value === 'track' || (sleepBoundary.value === 'album' && !albumTimerNext())
  }
  function blockHandoff() {
    if (excerpt.value || sleepBoundary.value === 'track') return true
    if (sleepBoundary.value !== 'album') return false
    const next = albumTimerNext()
    return !next || next.id !== predictNextTrack(false)?.id
  }
  function setBoundary(mode: SleepBoundary | null) {
    tabSync?.command({ action: 'boundary', mode })
    sleepBoundary.value = mode
  }
  function clearExcerpt() {
    if (!tabSync?.command({ action: 'clearExcerpt' })) excerpt.value = null
  }
  function openExcerpt(track: Track, range: TrackExcerpt, autoplay: boolean) {
    const times = trackExcerpt(range.start, range.end)
    if (!times) return
    if (tabSync?.command({ action: 'excerpt', trackId: track.id, range: times, play: autoplay }))
      return
    pauseLocal()
    if (currentTrack.value?.id !== track.id) store.selectQueuedTrack(track)
    excerpt.value = times
    if (!fitExcerptToDuration(backend.active().duration())) return
    seek(times.start)
    if (autoplay) void play()
  }
  function finishExcerpt() {
    const range = excerpt.value
    if (!range) return
    excerpt.value = null
    pauseLocal()
    seek(range.end)
    options.showNotice?.('片段已结束，按播放键可继续听整首')
  }
  function fitExcerptToDuration(total: number | null) {
    const range = excerpt.value
    if (!range || !total || range.end <= total) return true
    if (range.start < total) {
      excerpt.value = { start: range.start, end: total }
      return true
    }
    excerpt.value = null
    pauseLocal()
    seek(0)
    options.showNotice?.('片段起点超过了这首歌的时长，可从头播放')
    return false
  }
  function checkExcerpt() {
    window.clearTimeout(excerptAlarm)
    if (!excerpt.value || !localPlaying.value || disposed) return
    const channel = backend.active()
    if (channel.pendingSeekTime() !== null || waitingChannels.has(channel)) return
    const left = excerpt.value.end - playbackClock.displayTime(channel)
    if (left <= 0) {
      const total = channel.duration()
      if (total !== null && excerpt.value.end >= total) naturalEnd()
      else finishExcerpt()
    } else
      excerptAlarm = window.setTimeout(
        checkExcerpt,
        Math.max(40, (left * 1000) / (backend.elementOf(channel).playbackRate || 1)),
      )
  }
  function naturalEnd() {
    const stop = stopAtTrackEnd()
    if (stop) sleepBoundary.value = null
    if (excerpt.value) finishExcerpt()
    else if (stop) {
      pauseLocal()
      options.showNotice?.('定时关闭已完成')
    } else if (settings.value.playMode === 'single' && sleepBoundary.value !== 'album')
      replayCurrentTrack()
    else void next(false)
  }
  const autoTransition = createAutoTransitionScheduler({
    backend,
    clock: albumClock,
    currentTrack: () => currentTrack.value,
    nextTrack: predictNextTrack,
    nextSlot: () => preloadSlots.next,
    ownsPlayback: () =>
      !disposed && localPlaying.value && detachedTabPosition.value === null && coordination.owns(),
    busy: () => transition.isPreparing() || retiringChannel !== null || blockHandoff(),
    settings: () => settings.value,
    isAlbumContinuation,
    mixAnalysis: preanalysis.mixAnalysis,
    displayTime: playbackClock.displayTime,
    waiting: waitingChannels,
    output: albumOutput,
    buffering: () => budget.pressure.value === 'buffering',
    handoff: (target, mix, clockHandoff) => {
      void switchToTrack(target, {
        mix,
        clockHandoff,
        shouldPlay: true,
        direction: 'next',
        waitForReady: true,
        updateStore: () => store.nextTrack(false, target.id),
      })
    },
    onEnd: naturalEnd,
  })

  const audioPreloadDebug = useAudioPreloadDebug({
    watchSources: [
      adjacentBeatTargets,
      currentTrack,
      spectrumAvailable,
      isPlaying,
      () => settings.value.preloadNextTrack,
      () => settings.value.autoTransitionMode,
      () => settings.value.playMode,
      () => settings.value.adaptivePerformance,
      budget.pressure,
      followingTab,
      transitionStatus,
      lastTransition,
      () => !!store.activeMix,
    ],
    enabled: debugFor('playback', 'preload'),
    tab: options.debugTab,
    readPlayback: () => {
      const channel = backend.active()
      const audio = backend.elementOf(channel)
      const pcm = albumClock.owns(audio)
      const next = preloadSlots.next
      const preload = settings.value.preloadNextTrack
      const nextTrack = next.channel === retiringChannel ? null : next.track
      function transitionMode(): PlaybackDebug['transitionMode'] {
        if (!preload) return 'off'
        if (settings.value.playMode === 'single') return 'single'
        if (!backend.supportsOverlap()) return 'compatible'
        if (nextTrack && isAlbumContinuation(nextTrack)) return 'album'
        return settings.value.autoTransitionMode
      }
      const mode = transitionMode()
      return {
        ...readPlaybackChannel(channel, audio, {
          track: currentTrack.value,
          following: followingTab.value,
          retrying: recovery.active(),
          localPlaying: localPlaying.value,
          pcm,
          waiting: waitingChannels.has(channel),
        }),
        ...albumClock.diagnostics(),
        pressure: settings.value.adaptivePerformance ? budget.pressure.value : null,
        nextTitle: nextTrack?.title ?? null,
        transitionMode: mode,
        lead:
          (mode === 'album' || mode === 'smart-mix') && nextTrack
            ? albumClock.lookahead(next.channel.duration() ?? 0)
            : null,
        mix: store.activeMix ? { ...store.activeMix } : null,
      }
    },
    getElements: () => channels.map((channel) => backend.elementOf(channel)),
    getSlots: () =>
      (['previous', 'next'] as const).map((direction) => {
        const slot = preloadSlots[direction]
        return {
          direction,
          channel: slot.channel,
          audio: backend.elementOf(slot.channel),
          track: slot.track,
          protected: slot.channel === retiringChannel,
        }
      }),
  })
  watch(
    () => currentTrack.value?.id,
    () => resetBeatTracking(),
  )

  // 用户的新操作接管播放；旧 Promise、跳歌定时器和增益动画不再有写入权。
  function invalidatePlayback(resetRecovery = true, preserveAlbum = false): void {
    autoTransition.cancel()
    if (!preserveAlbum) albumClock.reset()
    progressWatchdog.reset()
    allowInterruptedStart = false
    clearWaitingTimeout()
    if (resetRecovery) {
      recovery.cancel()
      recoveryPosition = null
    }
    recoveryAttempt += 1
    const wasPreparing = transition.isPreparing()
    playbackVersion += 1
    pendingStart = null
    transition.cancel()
    for (const timeout of pendingPlayerTimeouts) window.clearTimeout(timeout)
    pendingPlayerTimeouts.clear()
    const retiring = retiringChannel
    retiringChannel = null
    store.activeMix = null
    if (wasPreparing) clearPreloads()
    for (const channel of channels) {
      cancelGainAnimation(channel)
      if (channel !== backend.active()) {
        if (channel === retiring || !backend.elementOf(channel).paused) channel.pause()
        channel.setGain(0)
      }
    }
    backend.active().setGain(1)
    refreshTargets()
  }

  function finishOutgoing(channel: AudioChannel): void {
    channel.pause()
    channel.setGain(0)
    if (retiringChannel === channel) {
      retiringChannel = null
      store.activeMix = null
    }
    refreshTargets()
    scheduleAdjacentPreload()
    const active = backend.active()
    if (albumClock.owns(backend.elementOf(active))) {
      queueMicrotask(() => {
        if (albumClock.owns(backend.elementOf(active))) autoTransition.tick(active)
      })
    }
  }

  // 跨源污染的善后全部在后端内部完成:换掉底层元素、迁移播放位置、重挂监听,
  // 通道句柄与其上的订阅都不变,所以这里只需要把频谱标记为不可用。
  // 预加载槽持有的也是句柄,不需要迁移引用
  function degradeBeatAnalysis() {
    if (beatAnalysisDegraded) return
    beatAnalysisDegraded = true
    spectrumAvailable.value = false
    if (!degradationWarned) {
      console.warn(
        '[useAudioPlayer] 音频源不支持 CORS,节拍分析已降级(播放不受影响)',
        backend.active().source(),
      )
      degradationWarned = true
    }
    stopBeatAnalysis()
  }

  function guardedStartBeatAnalysis() {
    if (iosBackgroundSafeAudio) return
    if (beatAnalysisDegraded) return
    void startBeatAnalysis()
  }

  function stopPlaybackForMissingTrack() {
    invalidatePlayback()
    for (const channel of channels) {
      cancelGainAnimation(channel)
      channel.release()
      channel.setGain(0)
    }
    backend.setActive(channels[0]!)
    playbackClock.notify()
    backend.active().setGain(1)
    currentTime.value = 0
    duration.value = 0
    isPlaying.value = false
    // 出声通道被拨回 channels[0],预加载槽必须跟着还原:
    // 切过歌之后 channels[0] 可能正被某个槽占着,不还原就会被预加载抢走
    resetSlotChannels()
    clearPreloadMessage()
    stopBeatAnalysis()
    syncMediaSession()
  }

  // 平台错误先归一成平台无关的原因,文案由核心层给
  function describePlaybackError(error: unknown, channel: AudioChannel) {
    return describePlaybackFailure(channel.classifyFailure(error))
  }

  function handleRecoverableFailure(channel: AudioChannel, reason: PlaybackFailureReason): boolean {
    // Offline loads may fail before the browser has enough data to detect a format.
    if (navigator.onLine === false && (reason === 'unsupported' || reason === 'unknown'))
      reason = 'network'
    if (reason !== 'network' && reason !== 'not-allowed') return false
    const position = channel.pendingSeekTime() ?? (channel.currentTime() || currentTime.value)
    const wantedPlayback = isPlaying.value
    invalidatePlayback(reason !== 'network')
    clearFailedTrack(currentTrack.value?.id ?? '')
    if (reason === 'not-allowed' || !wantedPlayback) {
      channel.pause()
      isPlaying.value = false
      stopBeatAnalysis()
      store.errorMessage = describePlaybackFailure(reason)
      return true
    }
    recoveryPosition = Math.max(0, position)
    currentTime.value = recoveryPosition
    waitingChannels.add(channel)
    stopBeatAnalysis()
    recovery.fail()
    channel.pause()
    playbackClock.notify()
    return true
  }

  function retryCurrentAudio(): void {
    if (disposed || !currentTrack.value || !isPlaying.value) return recovery.cancel()
    const channel = backend.active()
    const position = recoveryPosition ?? currentTime.value
    const attempt = ++recoveryAttempt
    const version = playbackVersion
    const isCurrent = () =>
      !disposed &&
      attempt === recoveryAttempt &&
      version === playbackVersion &&
      channel === backend.active()
    channel.load(currentTrack.value.audioUrl)
    channel.seek(position)
    currentTime.value = playbackClock.displayTime(channel)
    void channel
      .play()
      .then(() => {
        if (!isCurrent()) return
        recovery.settled()
        recoveryPosition = null
        waitingChannels.delete(channel)
        isPlaying.value = true
        store.clearResume()
        guardedStartBeatAnalysis()
        playbackClock.notify()
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return
        const reason = channel.classifyFailure(error)
        if (handleRecoverableFailure(channel, reason)) return
        recovery.cancel()
        if (reason !== 'aborted') handleActiveChannelError(channel)
      })
  }

  function clearWaitingTimeout(): void {
    if (waitingTimeout === undefined) return
    window.clearTimeout(waitingTimeout)
    pendingPlayerTimeouts.delete(waitingTimeout)
    waitingTimeout = undefined
  }

  function watchStarvedPlayback(channel: AudioChannel): void {
    clearWaitingTimeout()
    if (!isPlaying.value || recovery.active()) return
    if (navigator.onLine === false) {
      handleRecoverableFailure(channel, 'network')
      return
    }
    waitingTimeout = schedulePlayerTimeout(() => {
      waitingTimeout = undefined
      if (channel === backend.active() && isPlaying.value && waitingChannels.has(channel)) {
        handleRecoverableFailure(channel, 'network')
      }
    }, 12000)
  }

  async function play(): Promise<void> {
    if (disposed) return
    if (tabSync?.command({ action: 'play' })) return
    const retryPosition = recoveryPosition ?? detachedTabPosition.value
    detachedTabPosition.value = null
    invalidatePlayback()
    if (!currentTrack.value) {
      const first = store.queue[0] ?? store.tracks[0]
      if (!first) return
      store.selectTrack(first, store.queue.length ? store.queue : store.tracks)
    }
    coordination.claim()
    const version = playbackVersion
    const channel = backend.active()
    if (retryPosition !== null || channel.failed()) {
      const position = retryPosition ?? currentTime.value
      channel.load(currentTrack.value!.audioUrl)
      channel.seek(position)
      currentTime.value = playbackClock.displayTime(channel)
    }
    const source = channel.source()
    const trackId = currentTrack.value?.id
    const isCurrent = () =>
      !disposed &&
      version === playbackVersion &&
      channel === backend.active() &&
      channel.source() === source &&
      currentTrack.value?.id === trackId
    isPlaying.value = true
    try {
      channel.setGain(1)
      await channel.play()
      if (!isCurrent()) return
      isPlaying.value = true
      store.errorMessage = ''
      store.clearResume()
      guardedStartBeatAnalysis()
    } catch (error) {
      if (!isCurrent()) return
      if (handleRecoverableFailure(channel, channel.classifyFailure(error))) return
      allowInterruptedStart = channel.classifyFailure(error) === 'aborted'
      isPlaying.value = false
      store.errorMessage = describePlaybackError(error, channel)
    }
  }

  function pauseLocal(): void {
    invalidatePlayback()
    clearPreloads()
    for (const channel of channels) channel.pause()
    isPlaying.value = false
    stopBeatAnalysis()
  }

  function pause(): void {
    if (tabSync?.command({ action: 'pause' })) return
    pauseLocal()
  }

  function toggle() {
    if (isPlaying.value) pause()
    else void play()
  }

  function replayCurrentTrack() {
    if (!currentTrack.value) return
    listening.restartVisit()
    backend.active().seek(0)
    currentTime.value = 0
    playbackClock.notify()
    void play()
  }

  function seek(time: number) {
    if (!Number.isFinite(time)) return
    if (tabSync?.command({ action: 'seek', position: Math.max(0, time) })) return
    if (excerpt.value && (time < excerpt.value.start || time >= excerpt.value.end))
      excerpt.value = null
    if (detachedTabPosition.value !== null) {
      const target = Math.max(0, duration.value > 0 ? Math.min(time, duration.value) : time)
      detachedTabPosition.value = target
      currentTime.value = target
      playbackClock.notify()
      return
    }
    if (Number.isFinite(time) && transition.isPreparing()) invalidatePlayback()
    autoTransition.cancel()
    albumClock.reset()
    // 时长未知时通道会自己记下目标位置、等时长可用再落位;
    // 界面要立刻反映用户意图,所以两种结果都同步 currentTime
    const channel = backend.active()
    const resolution = resolveSeek(time, channel.duration())
    if (resolution.kind === 'ignore') return
    if (retiringChannel) {
      // End the audible overlap without cancelling the incoming play() result:
      // it still owns startup failure handling and analysis initialization.
      cancelGainAnimation(channel)
      cancelGainAnimation(retiringChannel)
      channel.setGain(1)
      finishOutgoing(retiringChannel)
    }
    store.clearResume()
    channel.seek(resolution.time)
    if (recovery.active()) recoveryPosition = resolution.time
    currentTime.value = resolution.time
    playbackClock.notify()
    tabSync?.publish(true)
  }

  interface SwitchOptions {
    clockHandoff?: boolean
    mix?: MixTransition
    shouldPlay: boolean
    direction: PreloadDirection
    waitForReady: boolean
    updateStore: () => void
  }

  function isAlbumContinuation(target: Track): boolean {
    const from = currentTrack.value
    return (
      !!from &&
      (settings.value.playMode === 'sequence' || settings.value.playMode === 'loop') &&
      !!options.isAlbumSuccessor?.(from, target)
    )
  }

  async function switchToTrack(track: Track, switchOptions: SwitchOptions): Promise<boolean> {
    const { shouldPlay, direction: requestedDirection, waitForReady, updateStore } = switchOptions
    if (disposed || (waitForReady && transition.isPreparing())) return false
    if (
      waitForReady &&
      shouldPlay &&
      (settings.value.autoTransitionMode === 'smart-mix' || isAlbumContinuation(track))
    ) {
      const standby = backend.elementOf(preloadSlots.next.channel)
      const reason = switchOptions.clockHandoff
        ? '音频时钟'
        : !settings.value.preloadNextTrack
          ? '未开启预加载'
          : !backend.supportsOverlap()
            ? '设备兼容模式'
            : albumClock.fallbackReason() ||
              (budget.pressure.value === 'buffering'
                ? '正在缓冲'
                : !albumOutput
                  ? '音频时钟不可用'
                  : preloadSlots.next.track?.id !== track.id
                    ? '备用音轨尚未载入'
                    : !hasHandoffBuffer(standby)
                      ? '备用音轨缓冲不足'
                      : '未能及时预约')
      lastTransition.value = `${currentTrack.value?.title ?? ''} → ${track.title} · ${switchOptions.clockHandoff ? reason : '原生切换：' + reason}`
    }
    detachedTabPosition.value = null
    if (shouldPlay) coordination.claim()
    invalidatePlayback(true, switchOptions.clockHandoff)
    const controller = transition.begin()
    if (!controller) return false
    // 异常时也释放准备阶段；任务身份继续保护异步播放与淡入淡出的回调。
    try {
      const wasPlaying = isPlaying.value
      const mix = switchOptions.mix
      const albumHandoff = waitForReady && shouldPlay && isAlbumContinuation(track)
      const useCrossfade =
        !iosBackgroundSafeAudio &&
        !backend.active().ended() &&
        !albumHandoff &&
        wasPlaying &&
        shouldPlay &&
        (mix !== undefined ||
          (settings.value.smoothTrackChange &&
            (!waitForReady || settings.value.autoTransitionMode === 'standard')))
      const slot = findSlotByTrack(track) ?? preloadSlots[requestedDirection]
      const direction = slot.direction

      if (waitForReady) {
        const ready =
          slotCanStart(slot, track) ||
          (slot.track?.id === track.id && slot.track.audioUrl === track.audioUrl
            ? await slot.ready
            : await loadSlot(direction, track))
        if (!transition.isCurrent(controller)) return false
        if (!ready) {
          clearFailedTrack(track.id)
          if (!backend.active().ended()) {
            store.errorMessage = describePlaybackFailure('network')
            transition.release(controller)
            return false
          }
          // The previous song has ended. Commit the intended next song so its
          // ordinary startup/recovery path owns offline waiting and retry.
          detachSlot(slot)
          slot.track = track
          slot.ready = null
          slot.channel.setGain(0)
          slot.channel.load(track.audioUrl)
        }
      } else if (
        slot.track?.id !== track.id ||
        slot.track.audioUrl !== track.audioUrl ||
        !slot.channel.source()
      ) {
        detachSlot(slot)
        slot.track = track
        slot.ready = null
        slot.channel.setGain(0)
        slot.channel.load(track.audioUrl)
        void preloadCover(track.cover)
      }

      // ===== 极简同步阶段:只做通道切换 + reactivity =====
      // 其余工作(syncMediaSession / 旧通道收尾 / 预加载调度)全部推迟到 microtask 之后,
      // 把连点时的感知延迟压到最低。
      const previous = backend.active()
      const previousGain = previous.gain()
      if (useCrossfade && !mix) {
        void fadePlayer(previous, previousGain, 0, FADE_OUT_DURATION_MS)
      }

      const oldTrack = currentTrack.value
      const { outgoing, incoming, releaseIncomingLyrics } = promoteSlot(slot, oldTrack)
      retiringChannel = outgoing
      const outgoingSource = outgoing.source()
      mountActiveAudioForIOS()
      // 智能混音可能已经在备用音轨上定位。手动切歌和专辑顺播都从零开始。
      const offset = albumClock.position(backend.elementOf(incoming)) ?? mix?.offset ?? 0
      if (Math.abs((incoming.pendingSeekTime() ?? incoming.currentTime()) - offset) > 0.01)
        incoming.seek(offset)
      incoming.setGain(useCrossfade && !switchOptions.clockHandoff ? 0 : 1)

      if ((useCrossfade || switchOptions.clockHandoff) && mix && oldTrack) {
        const total = outgoing.duration()
        store.activeMix = {
          outgoing: oldTrack.title,
          incoming: track.title,
          outgoingPosition: total ? Math.min(1, Math.max(0, outgoing.currentTime() / total)) : 0,
          outgoingGain: 1,
          incomingGain: 0,
        }
      }

      // 专辑接缝先把 play 交给浏览器音频线程，再通知队列、歌词、封面等同步观察者。
      const albumStart = albumHandoff ? incoming.play() : undefined

      // 同步写入 reactivity：UI 立刻刷新到新歌（标题/封面/进度归零）。
      clearPreloadMessage()
      const previousJourney = store.captureQueueJourney()
      committingSwitch = true
      try {
        updateStore()
      } finally {
        committingSwitch = false
        // LyricsPanel's track watcher joins the shared request before the speculative
        // subscriber is released; the rotated spare slot must no longer own it.
        void nextTick(releaseIncomingLyrics)
      }
      currentTime.value = offset
      duration.value = incoming.duration() ?? 0
      isPlaying.value = shouldPlay
      reconcileSpare(direction)
      playbackClock.notify()
      refreshTargets()
      transition.release(controller)

      if (!shouldPlay) {
        // 暂停状态切歌：极简同步路径（不需要 play()）
        finishOutgoing(outgoing)
        // 后台刷新 mediaSession + 调度预加载，避免阻塞主流程
        queueMicrotask(() => {
          if (!transition.isCurrent(controller)) return
          syncMediaSession()
          scheduleAdjacentPreload()
        })
        return true
      }

      // 异步启动新音频；不阻塞主流程。
      // mediaSession + 预加载调度推到 microtask，与 play() 启动并行进行。
      queueMicrotask(() => {
        if (!transition.isCurrent(controller)) return
        syncMediaSession()
        scheduleAdjacentPreload()
      })

      let startSettled = false
      const failStart = (error: unknown): void => {
        if (startSettled || !transition.isCurrent(controller)) return
        startSettled = true
        pendingStart = null
        // 先把失败原因归一出来:后面的 clearSlot 会清掉通道的 src,
        // 事后再 classifyFailure 只会得到"没有可用的音频地址"这种不准确的结论
        const reason = incoming.classifyFailure(error)
        if (switchOptions.clockHandoff) albumClock.reset()
        store.activeMix = null
        if (handleRecoverableFailure(incoming, reason)) return
        // 后端主动中止不拉黑曲目，也不触发失败跳过。
        if (reason === 'aborted') {
          // A CORS element replacement may abort the old startup and then emit
          // play on the same logical channel. Explicit pause/takeover clears this.
          allowInterruptedStart = true
          cancelGainAnimation(incoming)
          cancelGainAnimation(outgoing)
          incoming.setGain(1)
          finishOutgoing(outgoing)
          isPlaying.value = false
          return
        }
        markTrackFailed(track.id)
        const skipOnError = settings.value.skipOnError
        store.errorMessage = describePlaybackFailure(reason)
        incoming.pause()
        cancelGainAnimation(incoming)
        cancelGainAnimation(outgoing)
        const canFallBack = Boolean(
          oldTrack &&
          outgoing.source() === outgoingSource &&
          store.queue.some((candidate) => candidate.id === oldTrack.id),
        )
        if (skipOnError && canFallBack && oldTrack) {
          // 先迁移槽位再提交 store，避免同步 watcher 把出声通道当成预加载释放。
          const reverseSlot = preloadSlots[direction === 'next' ? 'previous' : 'next']
          reverseSlot.cleanup?.()
          backend.setActive(outgoing)
          playbackClock.notify()
          retiringChannel = null
          outgoing.setGain(1)
          reverseSlot.channel = incoming
          reverseSlot.track = null
          reverseSlot.ready = null
          clearSlot(reverseSlot)
          committingSwitch = true
          try {
            store.restoreQueueJourney(previousJourney, oldTrack)
          } finally {
            committingSwitch = false
          }
          currentTime.value = playbackClock.displayTime(outgoing)
          duration.value = outgoing.duration() ?? 0
          refreshTargets()
          mountActiveAudioForIOS()
        } else {
          store.restoreQueueJourney(previousJourney, null)
          finishOutgoing(outgoing)
        }
        // 回退已经做完(store 也指回了旧曲目),此刻的 predictNextTrack(true) 才与
        // 随后真正调度的 next(true) 是同一结果。跳过 / 回退 / 停止的取舍交给
        // core/audio/failure,由它保证提示语和实际发生的事一致
        const action = resolveFailureAction(reason, {
          skipOnError,
          hasNextTrack: Boolean(predictNextTrack(true)),
          canFallBack,
        })
        if (action.kind === 'skip') {
          preloadMessage.value = action.notice
          isPlaying.value = shouldPlay
          schedulePlayerTimeout(() => void next(true), 0)
        } else if (action.kind === 'fall-back') {
          // 显式恢复旧通道；失败原因保留为提示，避免成功播放后被清空。
          preloadMessage.value = action.notice
          isPlaying.value = shouldPlay
          if (shouldPlay) void play()
        } else {
          preloadMessage.value = ''
          finishOutgoing(outgoing)
          isPlaying.value = false
        }
      }
      pendingStart = { channel: incoming, fail: failStart }
      void (albumStart ?? incoming.play())
        .then(() => {
          // 启动期间用户又点了别的歌：本次播放作废，让新流程接管收尾
          if (startSettled || !transition.isCurrent(controller)) return
          startSettled = true
          pendingStart = null
          // 播放成功即解除失败标记：手动点选曾被拉黑的曲目时立即恢复
          clearFailedTrack(track.id)
          currentTime.value = playbackClock.displayTime(incoming)
          duration.value = incoming.duration() ?? 0
          isPlaying.value = true
          store.errorMessage = ''
          guardedStartBeatAnalysis()
          if (switchOptions.clockHandoff && mix && albumClock.mixing()) return
          if (useCrossfade && !switchOptions.clockHandoff && retiringChannel === outgoing) {
            const fadeInPromise =
              waitForReady && outgoing !== incoming
                ? crossfadePlayers(
                    outgoing,
                    incoming,
                    mix
                      ? Math.max(0, mix.startAt + mix.seconds - outgoing.currentTime()) * 1000
                      : undefined,
                    mix
                      ? (gains) => {
                          if (store.activeMix) {
                            store.activeMix.outgoingGain = gains.outgoing
                            store.activeMix.incomingGain = gains.incoming
                          }
                        }
                      : undefined,
                  )
                : fadePlayer(incoming, 0, 1, FADE_IN_DURATION_MS)
            void fadeInPromise.then((completed) => {
              if (!completed || !transition.isCurrent(controller)) return
              finishOutgoing(outgoing)
            })
          } else {
            finishOutgoing(outgoing)
          }
        })
        .catch(failStart)

      return true
    } finally {
      // 只有当前任务能释放锁，过期任务的 finally 不得干扰后续切歌。
      transition.release(controller)
    }
  }

  async function selectAndPlay(track: Track, queue: Track[]): Promise<void> {
    if (
      tabSync?.command({
        action: 'select',
        trackId: track.id,
        queueIds: queue.map((item) => item.id),
      })
    )
      return
    await switchToTrack(track, {
      shouldPlay: true,
      direction: 'next',
      waitForReady: false,
      updateStore: () => store.selectTrack(track, queue),
    })
  }

  async function selectQueuedAndPlay(track: Track): Promise<void> {
    if (tabSync?.command({ action: 'select', trackId: track.id })) return
    if (!store.queue.some((item) => item.id === track.id)) return
    await switchToTrack(track, {
      shouldPlay: true,
      direction: 'next',
      waitForReady: false,
      updateStore: () => store.selectQueuedTrack(track),
    })
  }

  async function next(manual = true) {
    if (manual && tabSync?.command({ action: 'next' })) return
    const albumStop = !manual && sleepBoundary.value === 'album'
    const track = albumStop ? albumTimerNext() : predictNextTrack(manual)
    if (!track) {
      if (albumStop) sleepBoundary.value = null
      pause()
      seek(0)
      return
    }
    await switchToTrack(track, {
      shouldPlay: isPlaying.value,
      direction: 'next',
      waitForReady: !manual,
      updateStore: () => store.nextTrack(manual || albumStop, track.id),
    })
  }

  async function previous() {
    if (tabSync?.command({ action: 'previous' })) return
    if (previousMeansRestart(backend.active().currentTime())) {
      invalidatePlayback()
      listening.restartVisit()
      seek(0)
      return
    }
    const candidate = store.peekPrevious(isTrackFailed)
    if (candidate) {
      await switchToTrack(candidate, {
        shouldPlay: isPlaying.value,
        direction: 'previous',
        waitForReady: false,
        updateStore: () => store.previousTrack(candidate.id),
      })
    }
  }

  const mediaSession = createMediaSession({
    currentTrack: () => currentTrack.value,
    isPlaying: () => isPlaying.value,
    currentTime: () => playbackClock.read().timeSeconds,
    play,
    pause,
    seek,
    next,
    previous,
  })
  const syncMediaSession = mediaSession.sync

  watch(
    () => [currentTrack.value, currentTrack.value?.audioUrl] as const,
    ([track], previousValue) => {
      if (followingTab.value) return
      const previousTrack = previousValue?.[0]
      if (previousTrack && previousTrack.id !== track?.id) {
        excerpt.value = null
        if (
          sleepBoundary.value === 'track' ||
          (sleepBoundary.value === 'album' && (!track || !sameAlbum(previousTrack, track)))
        )
          sleepBoundary.value = null
      }
      if (detachedTabPosition.value !== null && previousTrack?.id === track?.id) return
      detachedTabPosition.value = null
      if (!track) {
        stopPlaybackForMissingTrack()
        return
      }
      if (committingSwitch) return
      let resolvedUrl: string
      try {
        resolvedUrl = new URL(track.audioUrl, window.location.href).href
      } catch {
        // 畸形 audioUrl:new URL 抛 TypeError,不能让 watch 回调中断整个 reactivity 链。
        // 标记失败让后续 next/previous 自动跳过,并给出可见错误而不是静默卡住。
        markTrackFailed(track.id)
        store.errorMessage = '当前歌曲没有可用的音频地址'
        return
      }
      if (backend.active().source() === resolvedUrl && previousTrack?.id === track.id) return
      invalidatePlayback()
      mountActiveAudioForIOS()
      backend.active().load(track.audioUrl)
      refreshTargets()
      const resume = store.getResumePosition(track)
      if (resume !== null) {
        backend.active().seek(resume)
        currentTime.value = playbackClock.displayTime(backend.active())
      }
      syncMediaSession()
      scheduleAdjacentPreload()
      if (previousTrack && isPlaying.value) void play()
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => settings.value.volume,
    (volume) => {
      // 总音量作用于所有通道:正在淡入淡出的那一路也要按新的总音量重算
      backend.setMasterVolume(volume)
      albumClock.setVolume(volume)
    },
    { immediate: true },
  )
  watch(
    () => settings.value.autoTransitionMode,
    () => {
      if (albumClock.mixing()) invalidatePlayback()
      else if (!isAlbumContinuationForNext()) {
        autoTransition.cancel()
        albumClock.reset()
      }
    },
    { flush: 'sync' },
  )
  function isAlbumContinuationForNext() {
    const target = predictNextTrack(false)
    return !!target && isAlbumContinuation(target)
  }
  watch(
    () => settings.value.playMode,
    () => {
      autoTransition.cancel()
      if (albumClock.mixing()) invalidatePlayback()
      else albumClock.reset()
      if (transition.isPreparing()) invalidatePlayback()
      scheduleAdjacentPreload()
    },
    { flush: 'sync' },
  )
  watch(
    () => settings.value.preloadNextTrack,
    (enabled) => {
      if (!enabled) {
        autoTransition.cancel()
        if (albumClock.mixing()) invalidatePlayback()
        else albumClock.reset()
        if (transition.isPreparing()) invalidatePlayback()
        clearPreloads()
      } else scheduleAdjacentPreload()
    },
    { flush: 'sync' },
  )
  watch(
    () => store.queueVersion,
    () => {
      if (followingTab.value) return
      if (!committingSwitch) invalidatePlayback()
      pruneRemovedTracks()
      scheduleAdjacentPreload()
    },
    { flush: 'sync' },
  )
  watch(isPlaying, syncMediaSession)
  watch(
    [sleepBoundary, excerpt],
    () => {
      if (followingTab.value) return
      tabSync?.publish(true)
      if (!blockHandoff()) return
      autoTransition.cancel()
      albumClock.cancelNext()
      if (transition.isPreparing() && !committingSwitch) {
        invalidatePlayback()
        if (localPlaying.value && backend.active().ended()) naturalEnd()
      }
    },
    { flush: 'sync' },
  )
  watch([localPlaying, excerpt], checkExcerpt, { flush: 'post' })
  watch([isPlaying, () => currentTrack.value?.audioUrl], playbackClock.notify, { flush: 'post' })

  function handleTimeUpdate(channel: AudioChannel) {
    if (followingTab.value || detachedTabPosition.value !== null || channel !== backend.active())
      return
    currentTime.value = playbackClock.displayTime(channel)
    if (channel.pendingSeekTime() !== null) return
    if (excerpt.value) {
      checkExcerpt()
    } else autoTransition.tick(channel)
    mediaSession.syncPosition(channel.currentTime(), channel.duration())
  }

  // 每一路通道的订阅。通道是稳定句柄,后端内部换实现时这些订阅照常有效,
  // 不需要像以前那样在重建元素后重新绑一遍
  const channelSubscriptions: Array<() => void> = []

  function bindChannel(channel: AudioChannel) {
    const isActive = () =>
      !followingTab.value && detachedTabPosition.value === null && channel === backend.active()

    const syncDuration = () => {
      if (!isActive()) return
      duration.value = channel.duration() ?? 0
      fitExcerptToDuration(duration.value)
      currentTime.value = playbackClock.displayTime(channel)
      playbackClock.notify()
    }

    channelSubscriptions.push(
      channel.on('timeupdate', () => handleTimeUpdate(channel)),
      channel.on('durationchange', () => {
        if (!isActive()) return
        syncDuration()
        scheduleAdjacentPreload()
      }),
      channel.on('loadedmetadata', syncDuration),
      channel.on('canplay', () => {
        if (isActive()) {
          clearWaitingTimeout()
          scheduleAdjacentPreload()
        }
      }),
      channel.on('play', () => {
        if (followingTab.value || detachedTabPosition.value !== null) {
          channel.pause()
          return
        }
        if (isActive() && isPlaying.value && coordination.canPersist()) coordination.claim()
        if (isActive() && ((!isPlaying.value && !allowInterruptedStart) || !coordination.owns())) {
          channel.pause()
          return
        }
        if (isActive()) {
          allowInterruptedStart = false
          isPlaying.value = true
        }
      }),
      channel.on('playing', () => {
        if (followingTab.value || detachedTabPosition.value !== null) {
          channel.pause()
          return
        }
        if (isActive() && isPlaying.value && coordination.canPersist()) coordination.claim()
        if (isActive() && ((!isPlaying.value && !allowInterruptedStart) || !coordination.owns())) {
          channel.pause()
          return
        }
        waitingChannels.delete(channel)
        if (isActive() && allowInterruptedStart) {
          allowInterruptedStart = false
          isPlaying.value = true
        }
        if (isActive()) clearWaitingTimeout()
        if (isActive()) recovery.settled()
        if (isActive()) guardedStartBeatAnalysis()
        if (isActive()) playbackClock.notify()
      }),
      channel.on('waiting', () => {
        if (albumClock.owns(backend.elementOf(channel))) return
        if (isActive()) {
          autoTransition.cancel()
          if (albumClock.armed(backend.elementOf(channel))) albumClock.reset()
        }
        waitingChannels.add(channel)
        if (isActive()) watchStarvedPlayback(channel)
        if (isActive()) playbackClock.notify()
        if (isActive()) tabSync?.publish(true)
      }),
      channel.on('emptied', () => {
        waitingChannels.delete(channel)
        if (isActive()) playbackClock.notify()
      }),
      channel.on('pause', () => {
        if (!isActive() || transition.isPreparing() || recovery.active()) return
        // A bookmark can pause, seek and play within one gesture. By the time
        // the queued pause event arrives, the element may already be playing again.
        if (!backend.elementOf(channel).paused) return
        // 自然播完时浏览器先派 pause 再派 ended:这里若把 isPlaying 置 false,
        // ended 里的 next(false) 会以 shouldPlay=false 切歌但不播放。
        // 手动暂停走 pause() 直接置位,不受这条守卫影响
        if (channel.ended()) return
        autoTransition.cancel()
        albumClock.reset()
        isPlaying.value = false
        stopBeatAnalysis()
      }),
      channel.on('ended', () => {
        if (!isActive() || transition.isPreparing() || !isPlaying.value || !coordination.owns())
          return
        if (albumClock.owns(backend.elementOf(channel))) {
          autoTransition.tick(channel)
          return
        }
        if (albumClock.armed(backend.elementOf(channel))) return
        naturalEnd()
      }),
      channel.on('error', () => {
        if (!isActive() || !coordination.canPersist()) return
        handleActiveChannelError(channel)
      }),
    )
    for (const event of [
      'timeupdate',
      'play',
      'pause',
      'ended',
      'seeking',
      'seeked',
      'ratechange',
      'canplay',
      'loadeddata',
      'error',
    ] as const) {
      channelSubscriptions.push(
        channel.on(event, () => {
          if (event === 'canplay' || event === 'loadeddata') waitingChannels.delete(channel)
          if (isActive()) {
            if (
              event === 'ratechange' ||
              (event === 'seeking' && channel.pendingSeekTime() === null)
            ) {
              autoTransition.cancel()
              albumClock.reset()
            }
            if (event === 'seeked') {
              currentTime.value = playbackClock.displayTime(channel)
              if (
                excerpt.value &&
                channel.pendingSeekTime() === null &&
                currentTime.value + 0.1 < excerpt.value.start
              ) {
                excerpt.value = null
                pauseLocal()
                options.showNotice?.('这个音源无法跳到片段起点，可播放整首歌曲')
              }
            }
            if (
              excerpt.value &&
              (event === 'seeked' || event === 'ratechange' || event === 'canplay')
            )
              checkExcerpt()
            playbackClock.notify()
          }
          if (isActive() && event !== 'timeupdate') tabSync?.publish(true)
        }),
      )
    }
  }

  function handleActiveChannelError(channel: AudioChannel) {
    // 同一次启动的媒体 error 与 play rejection 共用一次失败处理。
    if (pendingStart?.channel === channel) {
      pendingStart.fail(new Error('media error'))
      return
    }
    const reason = channel.classifyFailure(new Error('media error'))
    if (handleRecoverableFailure(channel, reason)) return
    const failedTrack = currentTrack.value
    // 过渡期间失败也要释放锁,否则后续所有切歌都会被永久挡在入口
    const wasTransitioning = transition.isPreparing()
    invalidatePlayback()
    if (failedTrack) markTrackFailed(failedTrack.id)
    if (wasTransitioning) {
      console.warn('[useAudioPlayer] 切歌过程中当前音频出错', failedTrack?.id ?? '(无曲目)')
    }
    // 决策必须与随后调度的 next(false) 得出同一结果:先标记失败再预测后继,
    // 否则单曲循环下会预测到刚被拉黑的当前曲目,提示"正在继续播放"而实际已经停了
    const action = resolveFailureAction(reason, {
      skipOnError: Boolean(failedTrack) && settings.value.skipOnError,
      hasNextTrack: Boolean(predictNextTrack(false)),
      // 出错的就是正在出声的这一路,没有"刚才那一首"可以退回去
      canFallBack: false,
    })
    if (action.kind === 'skip') {
      preloadMessage.value = action.notice
      store.errorMessage = ''
      schedulePlayerTimeout(() => void next(false), 80)
    } else {
      pause()
      // 不跳过时透传真实原因(网络/解码/源不支持),别让播放器静默停住
      store.errorMessage = describePlaybackFailure(reason)
    }
  }

  for (const channel of channels) bindChannel(channel)
  mountActiveAudioForIOS()

  tabSync = createPlaybackSync({
    coordinator: coordination,
    getSnapshot: () => {
      const track = currentTrack.value
      if (!track) return null
      const clock = playbackClock.read()
      return {
        track,
        position: clock.timeSeconds,
        duration: duration.value,
        playing: isPlaying.value,
        advancing: clock.playing,
        playbackRate: clock.playbackRate,
        seeking: clock.seeking,
        ...(excerpt.value ? { excerpt: excerpt.value } : {}),
        ...(sleepBoundary.value ? { boundary: sleepBoundary.value } : {}),
      }
    },
    onSnapshot(state) {
      if (!followingTab.value) {
        followingTab.value = true
        listening.flush()
        pauseLocal()
        for (const channel of channels) channel.release()
        detachedTabPosition.value = null
      }
      store.setSyncedTrack(state.track)
      excerpt.value = state.excerpt ?? null
      sleepBoundary.value = state.boundary ?? null
      store.clearResume()
      currentTime.value = state.position
      duration.value = state.duration
      isPlaying.value = state.playing
      store.errorMessage = ''
      preloadMessage.value = ''
      playbackClock.notify()
      syncMediaSession()
      mediaSession.syncPosition(state.position, state.duration)
    },
    onTick(state) {
      currentTime.value = state.position
    },
    onStop(state) {
      // Leaving sync or losing the owner never starts audio without a user gesture.
      pauseLocal()
      detachedTabPosition.value = state.position
      followingTab.value = false
      currentTime.value = state.position
      playbackClock.notify()
    },
    async onCommand(command) {
      switch (command.action) {
        case 'boundary':
          setBoundary(command.mode)
          break
        case 'clearExcerpt':
          clearExcerpt()
          break
        case 'excerpt': {
          const track = store.tracks.find((item) => item.id === command.trackId)
          if (track) openExcerpt(track, command.range, command.play)
          break
        }
        case 'play':
          await play()
          break
        case 'pause':
          pause()
          break
        case 'seek':
          seek(command.position)
          break
        case 'next':
          await next()
          break
        case 'previous':
          await previous()
          break
        case 'select': {
          const track = store.tracks.find((item) => item.id === command.trackId)
          if (!track) break
          if (command.queueIds) {
            const byId = new Map(store.tracks.map((item) => [item.id, item]))
            const queue = command.queueIds
              .map((id) => byId.get(id))
              .filter((item): item is Track => !!item)
            await selectAndPlay(track, queue)
          } else await selectQueuedAndPlay(track)
          break
        }
      }
    },
  })
  playbackClock.subscribe(() => tabSync?.publish())
  watch(
    () => [settings.value.tabCoordination, settings.value.syncTabPlayback] as const,
    ([coordinated, sync]) => {
      if (!coordinated || !sync) tabSync?.setEnabled(false)
      coordination.setEnabled(coordinated)
      if (coordinated && isPlaying.value && !followingTab.value) coordination.claim()
      tabSync?.setEnabled(coordinated && sync)
    },
    { immediate: true, flush: 'post' },
  )
  watch([currentTrack, isPlaying, duration], () => tabSync?.publish(true), { flush: 'post' })

  const saveSession = () => {
    if (!coordination.canPersist()) return
    if (currentTrack.value) {
      const channel = backend.active()
      try {
        if (channel.source() === new URL(currentTrack.value.audioUrl, window.location.href).href)
          currentTime.value = playbackClock.displayTime(channel)
      } catch {
        /* Invalid sources are handled by the track watcher. */
      }
    }
    store.persistPlaybackSession()
  }
  const handlePageHide = (): void => {
    saveSession()
    listening.flush()
    tabSync?.release()
    coordination.release()
    pauseLocal()
  }
  window.addEventListener('pagehide', handlePageHide)

  onBeforeUnmount(() => {
    window.clearTimeout(excerptAlarm)
    try {
      window.removeEventListener('pagehide', handlePageHide)
      saveSession()
      listening.flush()
      tabSync?.dispose()
      coordination.dispose()
      disposed = true
      progressWatchdog.stop()
      recovery.dispose()
      playbackClock.dispose()
      waitingChannels.clear()
      invalidatePlayback()

      // 清理所有挂起的 timeout
      const timeoutsToClear = Array.from(pendingPlayerTimeouts)
      for (const timeout of timeoutsToClear) {
        try {
          window.clearTimeout(timeout)
        } catch (error) {
          console.warn('Failed to clear timeout:', error)
        }
      }
      pendingPlayerTimeouts.clear()

      // 停止节拍分析
      stopBeatAnalysis()

      // 停掉所有淡入淡出与它们占用的动画帧
      for (const channel of channels) cancelGainAnimation(channel)
      clearGainAnimationFrames()

      // 退订通道事件
      for (const stop of channelSubscriptions) {
        try {
          stop()
        } catch (error) {
          console.warn('退订通道事件失败:', error)
        }
      }
      channelSubscriptions.length = 0

      // 后端自己负责停播、清源、拆掉 iOS 宿主
      try {
        backend.dispose()
      } catch (error) {
        console.warn('释放播放后端失败:', error)
      }

      mediaSession.dispose()
    } catch (error) {
      console.error('Error during cleanup:', error)
    }
  })

  return {
    excerpt,
    openExcerpt,
    clearExcerpt,
    setBoundary,
    beatLevel,
    backgroundAudio: beatVisuals.signal,
    resourcePressure: budget.pressure,
    listeningStats: listening.stats,
    clearListeningHistory: listening.clear,
    getPlaybackSeconds: () => playbackClock.read().timeSeconds,
    getLyricsPlaybackState: playbackClock.read,
    subscribeLyricsPlayback: playbackClock.subscribe,
    beatBuildStatus: preanalysis.status,
    beatDebug: debugSnapshot ?? shallowRef(null),
    beatSchedulerDebug: preanalysis.debugSnapshot ?? shallowRef(null),
    audioPreloadDebug: audioPreloadDebug.state,
    playbackDebug: audioPreloadDebug.playback,
    transitionStatus,
    lastTransition,
    retryBeatBuild: preanalysis.retry,
    spectrumLevels,
    spectrumAvailable,
    preloadMessage,
    play,
    pause,
    toggle,
    seek,
    next,
    previous,
    selectAndPlay,
    selectQueuedAndPlay,
  }
}
