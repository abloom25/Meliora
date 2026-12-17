<script setup lang="ts">
  import {
    computed,
    defineAsyncComponent,
    nextTick,
    onBeforeUnmount,
    onMounted,
    ref,
    shallowRef,
    watch,
  } from 'vue'
  import { storeToRefs } from 'pinia'
  import {
    ArrowRight,
    Bug,
    ListMusic,
    MessageSquareText,
    Music,
    Repeat1,
    Repeat2,
    Settings,
    Share2,
    Shuffle,
    X,
  } from '@lucide/vue'
  import { usePlayerStore } from '../stores/player'
  import { useLibraryStore } from '../stores/library'
  import { usePlayerLibrary } from '../composables/usePlayerLibrary'
  import { usePlayerArtwork } from '../composables/usePlayerArtwork'
  import { resolveButtonColors } from '../core/theme/buttons'
  import { providePlayerCorners } from '../composables/usePlayerCorners'
  import { progressColors } from '../core/theme/palette'
  import { resolveTextColors } from '../core/theme/text'
  import { usePlayerPanels } from '../composables/usePlayerPanels'
  import { useAudioPlayer } from '../composables/useAudioPlayer'
  import { useLyricsWindow } from '../platform/web/useLyricsWindow'
  import { useRuntimeDebug } from '../platform/web/useRuntimeDebug'
  import { readAudioCacheUsage } from '../platform/web/beat-audio-cache'
  import { usePwaInstall } from '../platform/web/usePwaInstall'
  import { useSleepTimer } from '../composables/useSleepTimer'
  import { useFullscreen } from '../platform/web/useFullscreen'
  import { useTrackShare } from '../composables/useTrackShare'
  import { useLyricShareSelection } from '../composables/useLyricShareSelection'
  import { usePlayerLyricsDisplay } from '../composables/usePlayerLyricsDisplay'
  import { useKeyboardShortcuts } from '../composables/useKeyboardShortcuts'
  import { useHaptic } from '../platform/web/useHaptic'
  import { useDeviceDetection } from '../platform/web/useDeviceDetection'
  import { usePlayerLayoutMotion } from '../platform/web/usePlayerLayoutMotion'
  import { artworkFilters } from '../platform/web/artwork-background'
  import ArtworkBackground from '../components/ArtworkBackground.vue'
  import FlowBackground from '../components/FlowBackground.vue'
  import LyricsPanel from '../components/LyricsPanel.vue'
  import Dropdown from '../components/Dropdown.vue'
  import PlayerControls from '../components/PlayerControls.vue'
  import SettingsLoading from '../components/SettingsLoading.vue'
  import MinimalPlayerControls from '../components/MinimalPlayerControls.vue'
  import TrackList from '../components/TrackList.vue'
  import Toast from '../components/Toast.vue'
  import type { SleepBoundary, Track } from '../core/types'
  import type { DebugTab } from '../core/analysis/player-debug'
  import type { LyricsDebugSnapshot } from '../core/diagnostics/lyrics-debug'
  import type { LyricShareSelection } from '../core/lyrics/share'
  import { lyricShareTimeLabel } from '../core/lyrics/share'
  import { trackMatchesShareId } from '../core/library/tracks'
  import type { LyricBookmark } from '../core/lyrics/bookmarks'
  import { listeningTrackKey } from '../core/playback/listening-stats'
  import { createTrackShareUrl, webTrackShare } from '../platform/web/track-share'

  const LyricShareToolbar = defineAsyncComponent(
    () => import('../components/LyricShareToolbar.vue'),
  )

  const PlayerDebugPanel = import.meta.env.DEV
    ? defineAsyncComponent(() => import('../components/PlayerDebugPanel.vue'))
    : null

  const PLAY_MODE_META = {
    sequence: { text: '顺序播放', icon: ArrowRight },
    loop: { text: '列表循环', icon: Repeat2 },
    single: { text: '单曲循环', icon: Repeat1 },
    shuffle: { text: '随机播放', icon: Shuffle },
  } as const

  const { triggerHaptic, withHaptic } = useHaptic()

  const {
    compactViewport,
    portableDevice,
    phoneDevice,
    lyricsWindowSupported,
    viewportMode,
    isMobileSheet,
    isCompactLandscape,
    isShortLandscape,
    isMinimalPlayer,
    minimalArtworkVisible,
    minimalMetadataVisible,
    minimalMetadataPlacement,
    minimalArtworkWidth,
    minimalCoverSize,
    viewportWidth,
    viewportHeight,
    viewportLeft,
    viewportTop,
    landscapeStageHeight,
    landscapeCoverSize,
  } = useDeviceDetection()

  const store = usePlayerStore()
  const playerRoot = ref<HTMLElement | null>(null)
  const { currentTrack, currentTrackId, currentTime, duration, isPlaying, settings, tracks } =
    storeToRefs(store)
  // --beat-level 写入封面层和中性遮罩。关闭动态封面时，遮罩节点负责主题色光晕。
  // 节拍渲染适配器会在 RAF 中直接 setProperty 到这些节点，跳过根 :style 的样式重算。
  // 两种模糊度和饱和度只预绘制一次，逐帧按音乐强弱混合。
  const artworkBackgroundRef = ref<HTMLElement | null>(null)
  const backgroundOverlayRef = ref<HTMLElement | null>(null)
  const flowRef = ref<InstanceType<typeof FlowBackground> | null>(null)
  const flowReady = computed(() => Boolean(flowRef.value?.ready))
  // 队列小频谱 meter 由 TrackList 暴露,--spectrum-level-N 同样走 RAF 直写
  const trackListRef = ref<InstanceType<typeof TrackList> | null>(null)

  const hasTracks = computed(() => tracks.value.length > 0)
  const debugAvailable = computed(
    () => import.meta.env.DEV && hasTracks.value && settings.value.debugPanelEnabled,
  )
  const {
    listOpen,
    settingsOpen,
    debugOpen,
    panelsSoftened,
    chromeHidden,
    libraryDrawerStyle,
    settingsDrawerStyle,
    libraryDragging,
    settingsDragging,
    anyDrawerHalf,
    onTopbarClick,
    closePanelsAnimated,
    toggleLibrary,
    toggleSettings,
    toggleDebug,
    closeDebugPanel,
  } = usePlayerPanels({
    compactViewport,
    phoneDevice,
    isCompactLandscape,
    isMobileSheet,
    settingsAvailable: hasTracks,
    debugAvailable,
    autoHideChrome: () => settings.value.autoHideChrome,
    triggerHaptic,
  })
  const SettingsPanel = shallowRef<typeof import('../components/SettingsPanel.vue').default>()
  const settingsLoadFailed = ref(false)
  async function loadSettingsPanel() {
    settingsLoadFailed.value = false
    try {
      SettingsPanel.value = (await import('../components/SettingsPanel.vue')).default
    } catch {
      settingsLoadFailed.value = true
    }
  }
  watch(settingsOpen, (open) => {
    if (open && !SettingsPanel.value) void loadSettingsPanel()
  })
  function reloadPage() {
    window.location.reload()
  }
  const debugEnabled = computed(() => debugAvailable.value && debugOpen.value)
  const debugTab = ref<DebugTab>('beat')
  const lyricsDebugEnabled = computed(() => debugEnabled.value && debugTab.value === 'lyrics')
  watch(
    debugEnabled,
    (open) => {
      if (!open) debugTab.value = 'beat'
    },
    { flush: 'sync' },
  )
  const lyricsDebug = shallowRef<LyricsDebugSnapshot | null>(null)
  const { snapshot: runtimeDebug } = useRuntimeDebug(
    computed(() => debugEnabled.value && debugTab.value === 'runtime'),
    {
      readAudioCacheUsage,
    },
  )
  watch(lyricsDebugEnabled, (enabled) => {
    if (!enabled) lyricsDebug.value = null
  })
  watch(
    currentTrackId,
    () => {
      lyricsDebug.value = null
    },
    { flush: 'sync' },
  )

  const notice = ref('')
  const noticeId = ref(0)
  let noticeTimer = 0
  const {
    runtimeConfig,
    query,
    loading,
    loadFailed,
    sourceWarning,
    playlists,
    selectedPlaylistId,
    albumKey,
    isAlbumSuccessor,
    playlistTracks,
    filteredTracks,
    loadTracks,
  } = usePlayerLibrary({
    showNotice,
    clearNotice,
    onOpenSharedTrack: (track, seconds, range) => {
      if (range) {
        openExcerpt(track, range, false)
        showNotice('已定位到歌词片段，按播放键开始试听')
        return
      }
      pause()
      store.selectTrack(track, store.tracks)
      seek(seconds ?? 0)
    },
  })
  const activeSleepBoundary = ref<SleepBoundary | null>(null)

  const {
    preloadMessage,
    excerpt,
    openExcerpt,
    clearExcerpt,
    setBoundary,
    spectrumAvailable,
    backgroundAudio,
    resourcePressure,
    toggle,
    pause,
    seek,
    next,
    previous,
    selectAndPlay,
    beatBuildStatus,
    retryBeatBuild,
    beatDebug,
    beatSchedulerDebug,
    audioPreloadDebug,
    playbackDebug,
    transitionStatus,
    lastTransition,
    listeningStats,
    clearListeningHistory,
    getPlaybackSeconds,
    getLyricsPlaybackState,
    subscribeLyricsPlayback,
  } = useAudioPlayer({
    isAlbumSuccessor: (from, to) => isAlbumSuccessor(from, to),
    albumKey,
    sleepBoundary: activeSleepBoundary,
    showNotice,
    debugEnabled,
    debugTab,
    getBeatTargets: () =>
      flowReady.value ? [] : [artworkBackgroundRef.value, backgroundOverlayRef.value],
    getSpectrumTargets: () => [trackListRef.value?.spectrumMeter],
  })

  const {
    sleepBoundary,
    setSleepBoundary,
    sleepTimerMinutes,
    sleepTimerRemaining,
    formatSleepTimerRemaining,
    cancelSleepTimer,
    setSleepTimer,
  } = useSleepTimer({
    activeBoundary: activeSleepBoundary,
    setActiveBoundary: setBoundary,
    onPause: pause,
    onShowNotice: showNotice,
  })

  const toggleWithHaptic = withHaptic(toggle)
  const previousWithHaptic = withHaptic(previous, 'selection')
  const nextWithHaptic = withHaptic(next, 'selection')
  const cyclePlayModeWithHaptic = withHaptic(store.cyclePlayMode, 'heavy')

  const {
    theme,
    themeVariants,
    cssTransitionSupported,
    loadedCovers,
    failedCovers,
    markCoverLoaded,
    markCoverFailed,
    mainCoverReadyTrackId,
    backgroundImage,
    flowCover,
    flowTrackId,
    samplingFailed,
    mainCoverItems,
    setMainCoverImage,
    handleMainCoverLoaded,
    handleMainCoverError,
  } = usePlayerArtwork(currentTrack, settings)
  const textColors = computed(() => resolveTextColors(themeVariants.value, settings.value))
  const corners = providePlayerCorners(() => settings.value.cornerRadii)

  const {
    isOpen: lyricsWindowOpen,
    setSnapshot: setLyricsWindowSnapshot,
    toggleLyricsWindow,
    debugSnapshot: lyricsWindowDebug,
  } = useLyricsWindow({
    getPlaybackSeconds,
    getLyricsPlaybackState,
    subscribeLyricsPlayback,
    currentTrack,
    isPlaying,
    currentTime,
    debugEnabled: lyricsDebugEnabled,
    lyricAnimation: computed(() => settings.value.lyricAnimation),
    lyricScale: computed(() => settings.value.lyricScale),
    lyricWindowScale: computed(() => settings.value.lyricWindowScale),
    coverRadius: computed(() => corners.value['--player-cover-radius']),
    textColors,
  })
  const { canInstall, isInstalled, install, iosInstallAvailable } = usePwaInstall()

  // Fullscreen composable
  const { fullscreenActive, fullscreenSupported, toggleFullscreenMode } = useFullscreen({
    onShowNotice: showNotice,
  })

  // Track share composable
  const { shareCurrentTrack } = useTrackShare({
    currentTrack,
    onTriggerHaptic: triggerHaptic,
    onShowNotice: showNotice,
  })

  const {
    mobileView,
    lyricsEnabled,
    lyricAvailability,
    lyricsSnapshot,
    lyricsAvailable,
    lyricsVisible,
    lyricsPanelActive,
    songLyricStatus,
    songLyricSource,
    songHasWordTiming,
    minimalLyricMessage,
    selectMobileView,
    revealLyrics,
    showMobileLyrics,
    toggleLyrics,
    handleLyricAvailability,
    handleLyricsSnapshot,
  } = usePlayerLyricsDisplay({
    currentTrack,
    currentTrackId,
    hasTracks,
    isMobileSheet,
    isMinimalPlayer,
    onSelection: () => triggerHaptic('selection'),
    onSnapshot: setLyricsWindowSnapshot,
  })

  useKeyboardShortcuts({
    currentTime,
    duration,
    onToggle: toggleWithHaptic,
    onSeek: seek,
    onNext: nextWithHaptic,
    onPrevious: previousWithHaptic,
    onToggleLyrics: toggleLyrics,
  })

  const lyricsPanelRef = ref<InstanceType<typeof LyricsPanel> | null>(null)
  const getCalibrationLyrics = () => lyricsPanelRef.value?.getCalibrationLyrics() ?? null
  const library = useLibraryStore()
  function bookmarkTrack(mark: LyricBookmark) {
    const track =
      tracks.value.find((item) => listeningTrackKey(item) === mark.trackKey) ??
      tracks.value.find((item) => trackMatchesShareId(item, mark.shareId))
    if (!track) showNotice('当前曲库中找不到这首歌')
    return track
  }
  function playBookmark(mark: LyricBookmark) {
    const track = bookmarkTrack(mark)
    if (!track) return
    closePanelsAnimated()
    openExcerpt(track, mark, true)
  }
  async function shareBookmark(mark: LyricBookmark) {
    const track = bookmarkTrack(mark)
    if (!track) return
    try {
      await webTrackShare.copyText(createTrackShareUrl(track, mark.start, mark.end))
      showNotice('片段链接已复制')
    } catch {
      showNotice('浏览器未能复制链接，请重试')
    }
  }
  const favoriteIds = computed(() =>
    tracks.value.filter(library.isFavorite).map((track) => track.id),
  )
  const currentAlbum = computed(() => currentTrack.value?.album?.trim())
  const currentDisplayTitle = computed(() => {
    const track = currentTrack.value
    if (!track) return null
    return {
      title: track.title,
      versions: track.titleVersions ?? [],
    }
  })
  const {
    selection: lyricShareSelection,
    indices: lyricShareIndices,
    open: lyricShareOpen,
    previewOpen: lyricSharePreviewOpen,
    start: startLyricShare,
    toggleLine: toggleShareLine,
    close: closeLyricShare,
    release: releaseLyricShare,
  } = useLyricShareSelection(currentTrackId, lyricsPanelActive, showNotice)
  usePlayerLayoutMotion({
    layoutKey: () =>
      `${viewportMode.value}:${minimalArtworkVisible.value}:${minimalMetadataPlacement.value}:${lyricsVisible.value}:${mobileView.value}`,
    getTargets: () => [
      {
        key: 'cover',
        element: playerRoot.value?.querySelector<HTMLElement>('.artwork-frame') ?? null,
        scale: true,
        reveal: true,
      },
      {
        key: 'metadata',
        element: playerRoot.value?.querySelector<HTMLElement>('.primary-meta') ?? null,
        reveal: true,
      },
      {
        key: 'lyrics',
        element: playerRoot.value?.querySelector<HTMLElement>('.lyrics-column') ?? null,
      },
      {
        key: 'dock',
        element: playerRoot.value?.querySelector<HTMLElement>('.player-dock') ?? null,
      },
      {
        key: 'mobile-controls',
        element: playerRoot.value?.querySelector<HTMLElement>('.mobile-shared-controls') ?? null,
      },
    ],
  })
  usePlayerLayoutMotion({
    layoutKey: () =>
      `${viewportMode.value}:${isShortLandscape.value}:${listOpen.value}:${settingsOpen.value}:${debugOpen.value}`,
    getTargets: () =>
      ['library', 'settings', 'debug'].map((key) => ({
        key,
        element: playerRoot.value?.querySelector<HTMLElement>(`.${key}-drawer`) ?? null,
        resize: true,
      })),
  })
  const playModeText = computed(() => PLAY_MODE_META[settings.value.playMode].text)

  // 设置面板的入参按语义收成两组:定时关闭的状态、以及由各 composable 决定的能力开关。
  // 面板本身只读它们,不关心这些能力从哪来
  const settingsSleepTimer = computed(() => ({
    boundary: sleepBoundary.value,
    minutes: sleepTimerMinutes.value,
    remaining: sleepTimerRemaining.value,
    formatRemaining: formatSleepTimerRemaining,
  }))
  const settingsCapabilities = computed(() => ({
    flowUnavailable: Boolean(flowRef.value?.unavailable) || samplingFailed.value,
    portableDevice: portableDevice.value,
    fullscreenActive: fullscreenActive.value,
    fullscreenSupported: fullscreenSupported.value,
    lyricsWindowSupported: lyricsWindowSupported.value,
    lyricsWindowOpen: lyricsWindowOpen.value,
    hasCurrentTrack: Boolean(currentTrack.value),
    canInstall: canInstall.value,
    isInstalled: isInstalled.value,
    iosInstallAvailable: iosInstallAvailable.value,
  }))
  const settingsSongInfo = computed(() => ({
    track: currentTrack.value,
    duration: duration.value,
    lyricStatus: songLyricStatus.value,
    lyricSource: songLyricSource.value,
    hasWordTiming: songHasWordTiming.value,
    loading: loading.value,
    durationUnavailable: Boolean(store.errorMessage),
  }))
  const playModeIcon = computed(() => PLAY_MODE_META[settings.value.playMode].icon)
  const buttonColors = computed(() => {
    const { themeStyle, buttonColors } = settings.value
    return resolveButtonColors(themeVariants.value[themeStyle], themeStyle, buttonColors)
  })
  const progressPalette = computed(() =>
    progressColors(
      themeVariants.value,
      settings.value.progressColorEnabled ? settings.value.progressStyle : null,
    ),
  )
  // 延续均衡背景的饱和度，按钮色板切换不重新绘制封面。
  const artworkSaturation = computed(() => settings.value.backgroundSaturation * 0.82)
  const backgroundFilters = computed(() =>
    artworkFilters(settings.value.backgroundBlur, artworkSaturation.value),
  )
  const beatStyle = computed(() => ({
    ...textColors.value,
    ...corners.value,
    '--player-viewport-width': viewportWidth.value ? `${viewportWidth.value}px` : '100vw',
    '--player-viewport-height': viewportHeight.value ? `${viewportHeight.value}px` : '100dvh',
    '--player-viewport-left': `${viewportLeft.value}px`,
    '--player-viewport-top': `${viewportTop.value}px`,
    '--landscape-stage-height': `${landscapeStageHeight.value}px`,
    '--landscape-cover-size': `${landscapeCoverSize.value}px`,
    '--minimal-artwork-width': `${minimalArtworkWidth.value}px`,
    '--minimal-cover-size': `${minimalCoverSize.value}px`,
    // --beat-level 已移出本 computed：高频写入由节拍渲染适配器直接 setProperty 到目标节点，
    // 避免根元素 :style 改变触发整棵子树（233 个节点）样式重算。
    '--accent': theme.value.accent,
    '--accent-soft': theme.value.accentSoft,
    '--accent-rgb': theme.value.rgb,
    '--theme-secondary': theme.value.secondary,
    '--theme-ambient': theme.value.ambient,
    '--theme-glow': theme.value.glow,
    '--transport-normal': buttonColors.value.transport.normal,
    '--transport-hover': buttonColors.value.transport.hover,
    '--actions-normal': buttonColors.value.actions.normal,
    '--actions-hover': buttonColors.value.actions.hover,
    '--navigation-normal': buttonColors.value.navigation.normal,
    '--navigation-hover': buttonColors.value.navigation.hover,
    '--progress-start': progressPalette.value.start,
    '--progress-middle': progressPalette.value.middle,
    '--progress-end': progressPalette.value.end,
    '--button-ink': theme.value.onAccent,
    '--artwork-shade': theme.value.shade,
    '--background-blur': `${settings.value.backgroundBlur}px`,
    '--background-saturation': settings.value.backgroundSaturation.toFixed(2),
    '--artwork-base-filter': backgroundFilters.value[0],
    '--artwork-focus-filter': backgroundFilters.value[1],
    '--beat-brightness': settings.value.beatBrightness.toFixed(2),
  }))

  function showNotice(message: string) {
    noticeId.value++
    notice.value = message
    window.clearTimeout(noticeTimer)
    noticeTimer = window.setTimeout(() => {
      if (notice.value === message) notice.value = ''
    }, 2600)
  }

  function clearNotice() {
    notice.value = ''
    window.clearTimeout(noticeTimer)
  }

  function showOfflineNotice() {
    showNotice('已进入离线模式,正在使用缓存内容')
  }

  function showOnlineNotice() {
    showNotice('网络已恢复')
  }

  function selectTrack(track: Track) {
    triggerHaptic('selection')
    void selectAndPlay(track, filteredTracks.value)
  }

  function enqueueTrack(track: Track, next: boolean) {
    const alreadyQueued = store.queue.some((item) => item.id === track.id)
    store.enqueueTrack(track, next)
    showNotice(
      next
        ? `下一首播放：${track.title}`
        : alreadyQueued
          ? '歌曲已在播放队列中'
          : `已加入队列：${track.title}`,
    )
  }

  function toggleFavorite(track: Track) {
    showNotice(library.toggleFavorite(track) ? '已收藏歌曲' : '已取消收藏')
  }

  function removeQueuedTrack(id: string) {
    if (store.removeQueuedTrack(id)) showNotice('已移出播放队列')
  }

  async function openLyricsWindow() {
    if (!lyricsWindowSupported.value) {
      showNotice('手机和平板暂不支持歌词小窗')
      return
    }

    try {
      await toggleLyricsWindow()
    } catch {
      showNotice('浏览器阻止了歌词小窗，请允许弹出窗口')
    }
  }

  async function installPwa() {
    const installed = await install()
    showNotice(installed ? 'Meliora 已安装' : '已取消安装')
  }

  function showIosInstallGuide() {
    triggerHaptic('selection')
    showNotice('请点击 Safari 分享按钮,选择「添加到主屏幕」')
  }

  function openLyricShare(selection: LyricShareSelection) {
    selectMobileView('lyrics')
    startLyricShare(selection)
    triggerHaptic('light')
  }

  async function beginLyricShare(closeMenu: () => void) {
    closeMenu()
    closePanelsAnimated()
    revealLyrics()
    await nextTick()
    lyricsPanelRef.value?.startShare()
  }

  function shareSongFromMenu(closeMenu: () => void) {
    closeMenu()
    void shareCurrentTrack()
  }

  onMounted(() => {
    window.addEventListener('offline', showOfflineNotice)
    window.addEventListener('online', showOnlineNotice)
    void loadTracks().finally(() => {
      if (!navigator.onLine) showOfflineNotice()
    })
  })
  onBeforeUnmount(() => {
    window.clearTimeout(noticeTimer)
    window.removeEventListener('offline', showOfflineNotice)
    window.removeEventListener('online', showOnlineNotice)
  })

  watch(preloadMessage, (message) => {
    if (message) showNotice(message)
  })
  watch(
    () => store.errorMessage,
    (message) => {
      if (message) showNotice(message)
    },
  )
</script>

<template>
  <main
    ref="playerRoot"
    class="app-shell"
    :class="{
      'background-disabled': backgroundImage === 'none',
      'background-moving': isPlaying && backgroundImage !== 'none' && !flowReady,
      'flow-ready': flowReady,
      'beat-disabled': !settings.beatFlash || settings.beatBrightness === 0,
      'chrome-hidden': chromeHidden && !lyricShareOpen,
      'drawer-open': listOpen || settingsOpen || debugOpen,
      'mobile-sheet': isMobileSheet,
      'compact-landscape': isCompactLandscape,
      'short-landscape': isShortLandscape,
      'minimal-player': isMinimalPlayer,
      'minimal-artwork-visible': minimalArtworkVisible,
      'minimal-metadata-visible': minimalMetadataVisible,
      'minimal-metadata-beside': minimalMetadataPlacement === 'beside',
      'beat-active': !flowReady && isPlaying && settings.beatFlash && settings.beatBrightness > 0,
      'css-theme-transition': cssTransitionSupported,
      'classic-buttons': !settings.buttonColorEnabled,
    }"
    :style="beatStyle"
  >
    <Transition name="artwork-bg-swap">
      <div
        v-if="backgroundImage !== 'none' && !flowReady"
        :key="backgroundImage"
        ref="artworkBackgroundRef"
        class="artwork-background"
        :style="{ '--cover-image': backgroundImage }"
      >
        <ArtworkBackground
          :cover="currentTrack?.cover || ''"
          :blur="settings.backgroundBlur"
          :saturation="artworkSaturation"
        />
      </div>
    </Transition>
    <FlowBackground
      v-if="settings.backgroundStyle === 'flow' && backgroundImage !== 'none' && flowCover"
      ref="flowRef"
      :cover="flowCover"
      :track-id="flowTrackId"
      :playing="isPlaying"
      :speed="settings.flowSpeed"
      :texture="settings.flowTexture"
      :brightness="settings.flowBrightness"
      :blur="settings.backgroundBlur"
      :saturation="settings.backgroundSaturation"
      :intensity="settings.beatFlash ? settings.beatBrightness : 0"
      :audio="backgroundAudio"
      :pressure="resourcePressure"
      :mix="store.activeMix"
    />
    <div ref="backgroundOverlayRef" class="background-overlay" />

    <header class="topbar" @click="onTopbarClick">
      <div class="brand">
        <span>{{ runtimeConfig.siteName }}</span>
      </div>
      <div class="top-actions">
        <span v-if="sourceWarning" class="source-warning">{{ sourceWarning }}</span>
        <button
          v-if="debugAvailable"
          class="nav-button debug-button"
          :class="{ active: debugOpen }"
          :aria-label="debugOpen ? '关闭调试面板' : '打开调试面板'"
          :aria-expanded="debugOpen"
          aria-controls="player-debug-panel"
          title="调试"
          @click="toggleDebug"
        >
          <Bug :size="19" />
        </button>
        <Dropdown class="share-menu" teleport label="分享">
          <template #trigger="{ toggle: toggleShareMenu }">
            <button
              class="nav-button share-button"
              aria-label="分享"
              title="分享"
              :disabled="!currentTrack"
              @click="toggleShareMenu"
            >
              <Share2 :size="19" />
            </button>
          </template>
          <template #default="{ close }">
            <button class="share-menu-option" @click="shareSongFromMenu(close)">
              <Share2 :size="16" />分享歌曲
            </button>
            <button
              class="share-menu-option"
              :disabled="lyricAvailability !== 'available'"
              @click="beginLyricShare(close)"
            >
              <MessageSquareText :size="16" />分享歌词
            </button>
          </template>
        </Dropdown>
        <button
          class="nav-button settings-button"
          :class="{ active: settingsOpen && hasTracks }"
          :aria-expanded="settingsOpen && hasTracks"
          :aria-label="hasTracks ? (settingsOpen ? '关闭设置' : '打开设置') : '暂无歌曲,设置不可用'"
          :title="hasTracks ? '设置' : '暂无歌曲,设置不可用'"
          :disabled="!hasTracks"
          @click="toggleSettings"
        >
          <Settings :size="19" />
        </button>
      </div>
    </header>

    <Toast :message="notice" :message-id="noticeId" @dismiss="clearNotice" />

    <section
      class="now-playing-layout"
      :class="{
        'lyrics-hidden': !lyricsVisible,
        'cover-centered': isMobileSheet || (!lyricsVisible && !isShortLandscape),
        loading: loading && !store.tracks.length,
        softened: panelsSoftened,
      }"
    >
      <div v-if="lyricsAvailable" class="mobile-view-tabs">
        <button :class="{ active: mobileView === 'cover' }" @click="selectMobileView('cover')">
          正在播放
        </button>
        <button
          :class="{ active: mobileView === 'lyrics' && lyricsEnabled }"
          @click="showMobileLyrics"
        >
          歌词
        </button>
      </div>

      <article
        class="artwork-column"
        :class="{ 'mobile-hidden': lyricsVisible && mobileView !== 'cover' }"
      >
        <div
          class="artwork-frame"
          :class="{ loaded: currentTrack && mainCoverReadyTrackId === currentTrack.id }"
        >
          <template v-for="cover in mainCoverItems" :key="cover.key">
            <img
              class="artwork-glow"
              :src="cover.cover"
              alt=""
              aria-hidden="true"
              decoding="async"
              loading="eager"
              draggable="false"
            />
            <img
              :ref="setMainCoverImage"
              :src="cover.cover"
              :crossorigin="cover.corsRetried ? undefined : 'anonymous'"
              :alt="`${cover.title} 封面`"
              decoding="async"
              loading="eager"
              draggable="false"
              @load="handleMainCoverLoaded(cover.id, $event)"
              @error="handleMainCoverError(cover.id, cover.corsKey, $event)"
            />
          </template>
        </div>
        <Transition name="meta-swap" mode="out-in">
          <div :key="currentTrackId || 'empty-meta'" class="primary-meta">
            <template v-if="currentTrack && currentDisplayTitle">
              <h1 class="display-title">
                <span class="title-main">{{ currentDisplayTitle.title }}</span>
                <span
                  v-for="version in currentDisplayTitle.versions"
                  :key="version"
                  class="title-version"
                >
                  {{ version }}
                </span>
              </h1>
            </template>
            <h1 v-else>{{ loading && !store.tracks.length ? '正在载入音乐' : '选择一首音乐' }}</h1>
            <p>
              {{
                currentTrack?.artist ||
                (loading && !store.tracks.length ? '整理歌单与本地曲库' : '从曲库开始播放')
              }}
            </p>
            <small v-if="currentAlbum" class="album-name" :title="currentAlbum">{{
              currentAlbum
            }}</small>
            <button v-if="excerpt" class="excerpt-control" type="button" @click="clearExcerpt">
              片段 {{ lyricShareTimeLabel(excerpt.start) }}–{{ lyricShareTimeLabel(excerpt.end) }} ·
              切回整首
            </button>
          </div>
        </Transition>
      </article>

      <Transition name="lyrics-panel-swap" mode="out-in">
        <LyricsPanel
          ref="lyricsPanelRef"
          class="lyrics-column"
          :class="{ 'mobile-hidden': mobileView !== 'lyrics', 'lyrics-disabled': !lyricsVisible }"
          :active="lyricsPanelActive"
          :sharing="lyricShareOpen"
          :share-preview="lyricShareOpen && lyricSharePreviewOpen"
          :selected-indices="lyricShareIndices"
          :debug-enabled="lyricsDebugEnabled"
          :get-lyrics-playback-state="getLyricsPlaybackState"
          :subscribe-lyrics-playback="subscribeLyricsPlayback"
          @seek="seek"
          @availability="handleLyricAvailability"
          @snapshot="handleLyricsSnapshot"
          @share="openLyricShare"
          @share-toggle="toggleShareLine"
          @share-cancel="closeLyricShare"
          @debug="lyricsDebug = $event"
        >
          <template #share-tools>
            <Transition
              name="lyric-share-tools"
              @after-leave="releaseLyricShare"
              @before-leave="(element) => element.setAttribute('inert', '')"
            >
              <LyricShareToolbar
                v-if="lyricShareSelection"
                v-show="lyricShareOpen"
                :visible="lyricShareOpen"
                :selection="lyricShareSelection"
                :indices="lyricShareIndices"
                :duration="duration"
                @bookmark="
                  (range, name) =>
                    lyricShareSelection &&
                    library.saveBookmark(lyricShareSelection.track, range, name)
                "
                @preview="lyricSharePreviewOpen = $event"
                @close="closeLyricShare"
              />
            </Transition>
          </template>
        </LyricsPanel>
      </Transition>

      <p v-if="isMinimalPlayer && minimalLyricMessage" class="minimal-lyric-message" role="status">
        {{ minimalLyricMessage }}
      </p>
      <div class="mobile-shared-controls" :class="{ 'lyrics-mode': mobileView === 'lyrics' }">
        <PlayerControls
          variant="page"
          :on-toggle="toggleWithHaptic"
          :on-previous="previousWithHaptic"
          :on-next="nextWithHaptic"
          :on-seek="seek"
          :lyric-preview="lyricsSnapshot"
          :preview-enabled="false"
        />
        <div class="mobile-control-actions">
          <button :aria-label="playModeText" :title="playModeText" @click="cyclePlayModeWithHaptic">
            <component :is="playModeIcon" :size="20" />
          </button>
          <button
            :class="{ active: listOpen }"
            :aria-expanded="listOpen"
            :aria-label="listOpen ? '关闭曲库' : '打开曲库'"
            title="曲库"
            @click="toggleLibrary"
          >
            <ListMusic :size="21" />
          </button>
          <button
            :class="{ active: mobileView === 'lyrics' }"
            :aria-pressed="mobileView === 'lyrics'"
            :aria-label="mobileView === 'lyrics' ? '显示封面' : '显示歌词'"
            :disabled="lyricAvailability === 'unavailable'"
            @click="toggleLyrics"
          >
            <MessageSquareText :size="20" />
          </button>
        </div>
      </div>
    </section>

    <div class="minimal-controls-overlay">
      <Transition name="minimal-controls">
        <MinimalPlayerControls
          v-if="isMinimalPlayer"
          :class="{
            'classic-buttons': !settings.buttonColorEnabled,
            'classic-progress': !settings.progressColorEnabled,
          }"
          :is-playing="isPlaying"
          :current-time="currentTime"
          :mix="store.activeMix"
          :duration="duration"
          :disabled="!tracks.length"
          :on-toggle="toggleWithHaptic"
          :on-next="nextWithHaptic"
        />
      </Transition>
    </div>

    <footer class="player-dock">
      <div class="transport-float">
        <PlayerControls
          variant="bar"
          :on-toggle="toggleWithHaptic"
          :on-previous="previousWithHaptic"
          :on-next="nextWithHaptic"
          :on-seek="seek"
          :lyric-preview="lyricsSnapshot"
          :preview-enabled="!chromeHidden"
        />
      </div>
      <div class="bottom-progress">
        <PlayerControls
          variant="progress"
          :text-colors="textColors"
          :on-toggle="toggleWithHaptic"
          :on-previous="previousWithHaptic"
          :on-next="nextWithHaptic"
          :on-seek="seek"
          :lyric-preview="lyricsSnapshot"
          :preview-enabled="!chromeHidden"
        />
      </div>
      <div class="dock-actions">
        <button
          class="dock-play-mode"
          :aria-label="playModeText"
          :title="playModeText"
          @click="cyclePlayModeWithHaptic"
        >
          <component :is="playModeIcon" :size="19" />
        </button>
        <button
          :class="{ active: listOpen }"
          :aria-expanded="listOpen"
          :aria-label="listOpen ? '关闭曲库' : '打开曲库'"
          title="曲库"
          @click="toggleLibrary"
        >
          <ListMusic :size="20" />
        </button>
        <button
          :class="{ active: lyricsVisible }"
          :aria-pressed="lyricsVisible"
          :aria-label="lyricsVisible ? '隐藏歌词' : '显示歌词'"
          :title="
            lyricsVisible
              ? '隐藏歌词'
              : lyricAvailability === 'unavailable'
                ? '暂无歌词'
                : '显示歌词'
          "
          :disabled="!lyricsAvailable && !lyricsVisible"
          @click="toggleLyrics"
        >
          <MessageSquareText :size="19" />
        </button>
      </div>
    </footer>

    <Transition name="backdrop">
      <div
        v-if="listOpen || settingsOpen || debugOpen"
        class="drawer-backdrop"
        :class="{ 'is-half': anyDrawerHalf && !debugOpen, 'debug-backdrop': debugOpen }"
        @click="closePanelsAnimated"
      />
    </Transition>
    <Transition name="library-sheet">
      <aside
        v-if="listOpen"
        ref="libraryDrawerRef"
        class="side-drawer library-drawer"
        :class="{ 'is-dragging': libraryDragging }"
        :style="libraryDrawerStyle"
        role="dialog"
        aria-modal="true"
        aria-label="曲库"
      >
        <span
          ref="libraryHandleRef"
          class="drawer-grab-handle"
          aria-hidden="true"
          role="presentation"
        />
        <TrackList
          ref="trackListRef"
          v-model:playlist-id="selectedPlaylistId"
          :tracks="filteredTracks"
          :total="playlistTracks.length"
          :playlists="playlists"
          :favorite-ids="favoriteIds"
          :current-track-id="currentTrackId"
          :is-playing="isPlaying"
          :loading="loading"
          :load-failed="loadFailed"
          :query="query"
          :spectrum-available="spectrumAvailable"
          @update:query="query = $event"
          @select="selectTrack"
          @enqueue="enqueueTrack"
          @favorite="toggleFavorite"
          @remove="removeQueuedTrack"
          @move="store.moveQueuedTrack"
          @reload="loadTracks"
        >
          <template v-if="isCompactLandscape" #header-actions>
            <button
              class="nav-button drawer-close"
              aria-label="关闭曲库"
              @click="closePanelsAnimated"
            >
              <X :size="20" />
            </button>
          </template>
        </TrackList>
        <div v-if="currentTrack" class="drawer-mini-player">
          <span
            class="mini-artwork"
            :class="{ loaded: loadedCovers.has(currentTrack.cover ?? currentTrack.id) }"
          >
            <span class="small-cover-placeholder"><Music :size="18" fill="currentColor" /></span>
            <img
              v-if="currentTrack.cover && !failedCovers.has(currentTrack.cover ?? currentTrack.id)"
              :src="currentTrack.cover"
              alt=""
              loading="lazy"
              decoding="async"
              @load="markCoverLoaded(currentTrack.id, currentTrack.cover)"
              @error="markCoverFailed(currentTrack.id, currentTrack.cover)"
            />
          </span>
          <div>
            <strong class="mini-title">
              <span>{{ currentDisplayTitle?.title }}</span>
              <span
                v-for="version in currentDisplayTitle?.versions"
                :key="version"
                class="title-version mini"
              >
                {{ version }}
              </span>
            </strong>
            <small>{{ currentTrack.artist }}</small>
            <small v-if="currentAlbum" class="album-name" :title="currentAlbum">{{
              currentAlbum
            }}</small>
          </div>
          <PlayerControls
            variant="mini"
            :on-toggle="toggleWithHaptic"
            :on-previous="previousWithHaptic"
            :on-next="nextWithHaptic"
            :on-seek="seek"
          />
        </div>
      </aside>
    </Transition>

    <Transition name="settings-drop">
      <aside
        v-if="settingsOpen"
        ref="settingsDrawerRef"
        class="side-drawer settings-drawer"
        :class="{ 'is-dragging': settingsDragging }"
        :style="settingsDrawerStyle"
        role="dialog"
        aria-modal="true"
        aria-label="播放器设置"
        tabindex="-1"
      >
        <span
          ref="settingsHandleRef"
          class="drawer-grab-handle"
          aria-hidden="true"
          role="presentation"
        />
        <header>
          <div>
            <h2>播放器设置</h2>
          </div>
          <button
            v-if="isCompactLandscape"
            class="nav-button drawer-close"
            aria-label="关闭设置"
            @click="closePanelsAnimated"
          >
            <X :size="20" />
          </button>
        </header>
        <Transition name="settings-content" mode="out-in">
          <div v-if="SettingsPanel" class="settings-content">
            <SettingsPanel
              :play-mode-text="playModeText"
              :sleep-timer="settingsSleepTimer"
              :capabilities="settingsCapabilities"
              :theme-variants="themeVariants"
              :song-info="settingsSongInfo"
              :get-calibration-lyrics="getCalibrationLyrics"
              :get-playback-state="getLyricsPlaybackState"
              :beat-build="beatBuildStatus"
              :listening-stats="listeningStats"
              :clear-listening-history="clearListeningHistory"
              @beat-build-retry="retryBeatBuild"
              @cycle-play-mode="cyclePlayModeWithHaptic"
              @sleep-timer-change="setSleepTimer"
              @sleep-timer-cancel="cancelSleepTimer"
              @sleep-boundary="setSleepBoundary"
              @play-bookmark="playBookmark"
              @share-bookmark="shareBookmark"
              @toggle-fullscreen-mode="toggleFullscreenMode"
              @open-lyrics-window="openLyricsWindow"
              @install-pwa="installPwa"
              @show-ios-install-guide="showIosInstallGuide"
            />
          </div>
          <p v-else-if="settingsLoadFailed" role="alert">
            设置未能加载，请联网后刷新页面。<button class="nav-button" @click="reloadPage">
              刷新页面
            </button>
          </p>
          <SettingsLoading v-else label="正在加载设置" />
        </Transition>
      </aside>
    </Transition>
    <Transition name="debug-drawer">
      <aside
        v-if="debugEnabled"
        id="player-debug-panel"
        ref="debugDrawerRef"
        class="side-drawer debug-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="播放调试"
        tabindex="-1"
      >
        <PlayerDebugPanel
          v-model:active-tab="debugTab"
          :analysis-mode="settings.beatAnalysisMode"
          :beat="beatDebug"
          :scheduler="beatSchedulerDebug"
          :build="beatBuildStatus"
          :preload="audioPreloadDebug"
          :playback="playbackDebug"
          :transition-status="transitionStatus"
          :last-transition="lastTransition"
          :queue="store.queue"
          :current-track-id="currentTrackId"
          :playback-seconds="currentTime"
          :duration-seconds="duration"
          :playing="isPlaying"
          :brightness="settings.beatBrightness"
          :play-mode-text="playModeText"
          :lyrics="lyricsDebug"
          :lyrics-window="lyricsWindowDebug"
          :lyrics-window-supported="lyricsWindowSupported"
          :has-current-track="Boolean(currentTrack)"
          :runtime="runtimeDebug"
          @close="closeDebugPanel"
          @toggle-lyrics-window="openLyricsWindow"
        />
      </aside>
    </Transition>
  </main>
</template>

<style scoped lang="scss" src="../styles/player-view.scss"></style>
<style scoped>
  .excerpt-control {
    display: block;
    width: fit-content;
    max-width: 100%;
    margin: 6px auto;
    padding: 5px 9px;
    border: 0;
    border-radius: calc(8px * var(--player-control-scale, 1));
    background: rgba(255, 255, 255, 0.09);
    color: var(--text);
    font: inherit;
    font-size: 0.74rem;
    cursor: pointer;
  }
</style>
