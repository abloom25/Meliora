import { computed, ref, shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { usePlayerLyricsDisplay } from '../composables/usePlayerLyricsDisplay'
import type { LyricsSnapshot, Track } from '../core/types'
import { registerTrackLyrics } from '../services/lyrics'

function setupDisplay() {
  const currentTrack = shallowRef<Track | null>(null)
  const options = {
    currentTrack,
    currentTrackId: computed(() => currentTrack.value?.id ?? null),
    hasTracks: ref(false),
    isMobileSheet: ref(false),
    isMinimalPlayer: ref(false),
    onSelection: vi.fn(),
    onSnapshot: vi.fn(),
  }
  return { options, display: usePlayerLyricsDisplay(options) }
}

const track: Track = {
  id: 'one',
  title: 'One',
  artist: 'Artist',
  audioUrl: '/one.mp3',
  kind: 'local',
}
const snapshot: LyricsSnapshot = {
  status: 'ready',
  source: 'local',
  activeIndex: 0,
  lines: [{ text: '字', time: 0, words: [{ text: '字', time: 0, duration: 1 }] }],
}

describe('player lyrics display', () => {
  it('restores the desktop preference on leaving the minimal layout', () => {
    const { options, display } = setupDisplay()
    display.toggleLyrics()
    expect(options.onSelection).not.toHaveBeenCalled()
    display.handleLyricAvailability('loading')
    expect(display.lyricsPanelActive.value).toBe(true)
    display.toggleLyrics()
    expect(display.lyricsVisible.value).toBe(false)
    options.isMinimalPlayer.value = true
    display.toggleLyrics()
    expect(display.lyricsPanelActive.value).toBe(true)
    expect(options.onSelection).toHaveBeenCalledTimes(1)
    options.isMinimalPlayer.value = false
    expect(display.lyricsPanelActive.value).toBe(false)
  })

  it('switches mobile tabs, reveals lyrics for sharing and returns to the cover on unavailability', () => {
    const { options, display } = setupDisplay()
    options.isMobileSheet.value = true
    display.showMobileLyrics()
    expect(options.onSelection).not.toHaveBeenCalled()
    display.handleLyricAvailability('available')
    expect(display.lyricsPanelActive.value).toBe(false)
    display.showMobileLyrics()
    expect(display.lyricsPanelActive.value).toBe(true)
    display.selectMobileView('cover')
    display.toggleLyrics()
    expect(display.lyricsPanelActive.value).toBe(true)
    display.toggleLyrics()
    expect(display.lyricsPanelActive.value).toBe(false)
    display.revealLyrics()
    expect(display.lyricsPanelActive.value).toBe(true)
    expect(options.onSelection).toHaveBeenCalledTimes(3)
    display.handleLyricsSnapshot(snapshot)
    display.handleLyricAvailability('unavailable')
    expect(display.lyricsSnapshot.value).toBeNull()
    expect(display.mobileView.value).toBe('cover')
  })

  it('resets on a change of song ID and preserves the snapshot on a library refresh', () => {
    const { options, display } = setupDisplay()
    options.isMobileSheet.value = true
    const song = { ...track }
    registerTrackLyrics(song, { cacheKey: song.id, load: async () => [] })
    options.currentTrack.value = song
    expect(display.lyricAvailability.value).toBe('loading')
    display.handleLyricAvailability('available')
    display.showMobileLyrics()
    display.handleLyricsSnapshot(snapshot)
    options.currentTrack.value = { ...song }
    expect(display.lyricsSnapshot.value).toBe(snapshot)
    expect(display.songHasWordTiming.value).toBe(true)
    expect(display.songLyricSource.value).toBe('local')
    expect(options.onSnapshot).toHaveBeenCalledExactlyOnceWith(snapshot)

    const second = { ...song, id: 'two' }
    registerTrackLyrics(second, { cacheKey: second.id, load: async () => [] })
    options.currentTrack.value = second
    expect(display.lyricsSnapshot.value).toBeNull()
    expect(display.songHasWordTiming.value).toBe(false)
    expect(display.songLyricSource.value).toBeNull()
    expect(display.songLyricStatus.value).toBe('loading')
    expect(display.mobileView.value).toBe('lyrics')
    options.currentTrack.value = null
    expect(display.mobileView.value).toBe('cover')
    expect(display.lyricAvailability.value).toBe('unavailable')
  })

  it('distinguishes empty library, no selection, loading, empty lyrics and failure', () => {
    const { options, display } = setupDisplay()
    expect(display.minimalLyricMessage.value).toBe('暂无歌曲')
    options.hasTracks.value = true
    expect(display.minimalLyricMessage.value).toBe('点击播放开始听歌')
    options.currentTrack.value = track
    expect(display.minimalLyricMessage.value).toBe('这首歌暂无歌词')
    display.handleLyricAvailability('loading')
    expect(display.minimalLyricMessage.value).toBe('正在加载歌词')
    display.handleLyricAvailability('available')
    display.handleLyricsSnapshot(snapshot)
    expect(display.minimalLyricMessage.value).toBe('')
    display.handleLyricAvailability('unavailable')
    display.handleLyricsSnapshot({ lines: [], activeIndex: -1, status: 'empty' })
    expect(display.minimalLyricMessage.value).toBe('这首歌暂无歌词')
    display.handleLyricsSnapshot({ lines: [], activeIndex: -1, status: 'error' })
    expect(display.minimalLyricMessage.value).toBe('歌词加载失败')
  })
})
