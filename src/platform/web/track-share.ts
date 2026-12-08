import type { Track } from '../../core/types'
import { createTrackShareId, formatTrackDisplayTitle } from '../../core/library/tracks'
import {
  formatTrackShareTime,
  trackExcerpt,
  type TrackSharePlatform,
} from '../../core/library/track-share'

/** Start from the public page path so a share never leaks the caller's query or fragment. */
export function createTrackShareUrl(track: Track, seconds?: number, end?: number): string {
  const url = new URL(window.location.pathname, window.location.origin)
  url.searchParams.set('share', createTrackShareId(track))
  const time = seconds === undefined ? null : formatTrackShareTime(seconds)
  if (time !== null) url.searchParams.set('t', time)
  const excerpt = trackExcerpt(seconds, end)
  if (excerpt) url.searchParams.set('end', String(excerpt.end))
  return url.href
}

async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return
    }
  } catch {
    // Some browsers expose the Clipboard API but deny writes to this document.
  }
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.append(textarea)
  try {
    textarea.select()
    if (!document.execCommand('copy')) throw new Error('Clipboard copy failed')
  } finally {
    textarea.remove()
  }
}

export const webTrackShare: TrackSharePlatform = {
  copyText,
  async shareTrack(track) {
    const url = createTrackShareUrl(track)
    const title = `${formatTrackDisplayTitle(track)} - ${track.artist}`
    const data = { title, text: `Meliora: ${title}`, url }
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data)
        return 'shared'
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    }
    await copyText(`${title}\n${url}`)
    return 'copied'
  },
}
