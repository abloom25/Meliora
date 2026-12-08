import type { Track } from '../types'

export interface TrackSharePlatform {
  shareTrack(track: Track): Promise<'shared' | 'copied' | 'cancelled'>
  copyText(value: string): Promise<void>
}

/** Reject corrupt links before their time can become a pending media seek. */
export const MAX_TRACK_SHARE_SECONDS = 24 * 60 * 60

export interface TrackExcerpt {
  start: number
  end: number
}

export function trackExcerpt(start: unknown, end: unknown): TrackExcerpt | null {
  if (typeof start !== 'number' || typeof end !== 'number') return null
  const from = formatTrackShareTime(start)
  const to = formatTrackShareTime(end)
  return from !== null && to !== null && Number(to) > Number(from)
    ? { start: Number(from), end: Number(to) }
    : null
}

export function formatTrackShareTime(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_TRACK_SHARE_SECONDS) return null
  return String(Math.round(seconds * 1000) / 1000)
}

export function parseTrackShareTime(value: string | null | undefined): number | null {
  if (!value || value.length > 32 || !/^\d+(?:\.\d+)?$/.test(value)) return null
  const formatted = formatTrackShareTime(Number(value))
  return formatted === null ? null : Number(formatted)
}
