import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { Track } from '../core/types'
import { listeningTrackKey } from '../core/playback/listening-stats'
import { sanitizeFavoriteKeys } from '../core/library/personal-library'
import { settingsStore } from '../platform/settings-store'
import { createTrackShareId, formatTrackDisplayTitle } from '../core/library/tracks'
import { trackExcerpt, type TrackExcerpt } from '../core/library/track-share'
import {
  bookmarkKey,
  MAX_BOOKMARKS,
  readBookmarks,
  type LyricBookmark,
} from '../core/lyrics/bookmarks'

const FAVORITES_KEY = 'meliora:favorite-tracks'
const BOOKMARKS_KEY = 'meliora:lyric-bookmarks'

export const useLibraryStore = defineStore('library', () => {
  let saved: unknown
  try {
    saved = JSON.parse(settingsStore().getItem(FAVORITES_KEY) || '[]')
  } catch {
    saved = []
  }
  const favoriteKeys = ref(sanitizeFavoriteKeys(saved))
  const favorites = computed<ReadonlySet<string>>(() => new Set(favoriteKeys.value))

  function isFavorite(track: Track): boolean {
    return favorites.value.has(listeningTrackKey(track))
  }

  function toggleFavorite(track: Track): boolean {
    const key = listeningTrackKey(track)
    const selected = !favorites.value.has(key)
    favoriteKeys.value = selected
      ? [key, ...favoriteKeys.value].slice(0, 5000)
      : favoriteKeys.value.filter((existing) => existing !== key)
    settingsStore().setItem(FAVORITES_KEY, JSON.stringify(favoriteKeys.value))
    return selected
  }

  const bookmarks = ref(readBookmarks(settingsStore().getItem(BOOKMARKS_KEY)))
  function writeMarks(next: LyricBookmark[]) {
    bookmarks.value = next
    settingsStore().setItem(BOOKMARKS_KEY, JSON.stringify(next))
  }
  function saveBookmark(track: Track, range: TrackExcerpt, name: string) {
    const times = trackExcerpt(range.start, range.end)
    if (!name.trim() || !times) return
    const mark = {
      ...times,
      name: name.trim().slice(0, 80),
      title: formatTrackDisplayTitle(track).slice(0, 256),
      shareId: createTrackShareId(track),
      trackKey: listeningTrackKey(track),
    }
    writeMarks(
      [mark, ...bookmarks.value.filter((item) => bookmarkKey(item) !== bookmarkKey(mark))].slice(
        0,
        MAX_BOOKMARKS,
      ),
    )
  }
  function removeBookmark(mark: LyricBookmark) {
    writeMarks(bookmarks.value.filter((item) => bookmarkKey(item) !== bookmarkKey(mark)))
  }
  return { favorites, isFavorite, toggleFavorite, bookmarks, saveBookmark, removeBookmark }
})
