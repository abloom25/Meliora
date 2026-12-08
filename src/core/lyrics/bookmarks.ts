import { trackExcerpt, type TrackExcerpt } from '../library/track-share'

export interface LyricBookmark extends TrackExcerpt {
  shareId: string
  trackKey: string
  name: string
  title: string
}

export const MAX_BOOKMARKS = 500

export function bookmarkKey(mark: LyricBookmark): string {
  return JSON.stringify([mark.trackKey, mark.start, mark.end])
}

export function readBookmarks(raw: string | null): LyricBookmark[] {
  try {
    const saved: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(saved)) return []
    const marks = new Map<string, LyricBookmark>()
    for (const item of saved.slice(0, MAX_BOOKMARKS)) {
      if (
        !item ||
        typeof item.shareId !== 'string' ||
        !/^[a-z0-9]{1,16}$/.test(item.shareId) ||
        typeof item.trackKey !== 'string' ||
        !item.trackKey ||
        item.trackKey.length > 2048 ||
        typeof item.title !== 'string' ||
        typeof item.name !== 'string' ||
        !item.name.trim()
      )
        continue
      const range = trackExcerpt(item.start, item.end)
      if (!range) continue
      const mark = {
        ...range,
        shareId: item.shareId,
        trackKey: item.trackKey,
        title: item.title.slice(0, 256),
        name: item.name.trim().slice(0, 80),
      }
      marks.set(bookmarkKey(mark), mark)
    }
    return [...marks.values()]
  } catch {
    return []
  }
}
