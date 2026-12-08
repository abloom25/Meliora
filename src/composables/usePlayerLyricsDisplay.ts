import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import type { LyricAvailability, LyricStatus, LyricsSnapshot, Track } from '../core/types'
import { hasTrackLyricsSource } from '../services/lyrics'

type MobileView = 'cover' | 'lyrics'

interface PlayerLyricsDisplayOptions {
  currentTrack: Readonly<Ref<Track | null>>
  currentTrackId: Readonly<Ref<string | null>>
  hasTracks: Readonly<Ref<boolean>>
  isMobileSheet: Readonly<Ref<boolean>>
  isMinimalPlayer: Readonly<Ref<boolean>>
  onSelection: () => void
  onSnapshot: (snapshot: LyricsSnapshot) => void
}

export function usePlayerLyricsDisplay(options: PlayerLyricsDisplayOptions) {
  const mobileView = ref<MobileView>('cover')
  const lyricsEnabled = ref(true)
  const lyricAvailability = ref<LyricAvailability>('unavailable')
  const lyricsSnapshot = shallowRef<LyricsSnapshot | null>(null)
  const lyricsAvailable = computed(() => lyricAvailability.value !== 'unavailable')
  // 极简布局始终显示歌词区域，离开时恢复完整布局的显示偏好。
  const lyricsVisible = computed(
    () => options.isMinimalPlayer.value || (lyricsEnabled.value && lyricsAvailable.value),
  )
  const lyricsPanelActive = computed(
    () => lyricsVisible.value && (!options.isMobileSheet.value || mobileView.value === 'lyrics'),
  )
  const songLyricStatus = computed<LyricStatus>(
    () =>
      lyricsSnapshot.value?.status ?? (lyricAvailability.value === 'loading' ? 'loading' : 'idle'),
  )
  const songLyricSource = computed(() => lyricsSnapshot.value?.source ?? null)
  const lines = computed(() => lyricsSnapshot.value?.lines)
  const songHasWordTiming = computed(
    () => lines.value?.some((line) => Boolean(line.words?.length)) ?? false,
  )
  const minimalLyricMessage = computed(() => {
    if (!options.currentTrack.value)
      return options.hasTracks.value ? '点击播放开始听歌' : '暂无歌曲'
    if (songLyricStatus.value === 'error') return '歌词加载失败'
    if (!lyricsAvailable.value || songLyricStatus.value === 'empty') return '这首歌暂无歌词'
    if (lyricAvailability.value === 'loading') return '正在加载歌词'
    return ''
  })

  function selectMobileView(view: MobileView): void {
    mobileView.value = view
  }

  function revealLyrics(): void {
    lyricsEnabled.value = true
    mobileView.value = 'lyrics'
  }

  function showMobileLyrics(): void {
    if (!lyricsAvailable.value) return
    options.onSelection()
    revealLyrics()
  }

  function toggleLyrics(): void {
    if (options.isMinimalPlayer.value || !lyricsAvailable.value) return
    options.onSelection()
    if (options.isMobileSheet.value) {
      lyricsEnabled.value = true
      mobileView.value = mobileView.value === 'lyrics' ? 'cover' : 'lyrics'
    } else {
      lyricsEnabled.value = !lyricsEnabled.value
    }
  }

  function handleLyricAvailability(availability: LyricAvailability): void {
    lyricAvailability.value = availability
    if (availability === 'unavailable') {
      mobileView.value = 'cover'
      lyricsSnapshot.value = null
    }
  }

  function handleLyricsSnapshot(snapshot: LyricsSnapshot): void {
    lyricsSnapshot.value = snapshot
    options.onSnapshot(snapshot)
  }

  watch(
    options.currentTrackId,
    () => {
      const hasSource = hasTrackLyricsSource(options.currentTrack.value)
      lyricAvailability.value = hasSource ? 'loading' : 'unavailable'
      lyricsSnapshot.value = null
      if (!hasSource && options.isMobileSheet.value) mobileView.value = 'cover'
    },
    { flush: 'sync' },
  )

  return {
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
  }
}
