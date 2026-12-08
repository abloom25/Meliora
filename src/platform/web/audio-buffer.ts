/** Media seconds available in the single buffered range covering the requested position. */
export function continuousBufferedSeconds(
  ranges: TimeRanges,
  position: number,
  startTolerance = 0,
): number {
  for (let index = 0; index < ranges.length; index++) {
    if (ranges.start(index) > position + startTolerance) break
    const end = ranges.end(index)
    if (end > position) return end - position
  }
  return 0
}

const MIN_HANDOFF_BUFFER_SECONDS = 3

export function hasHandoffBuffer(audio: HTMLAudioElement, offset = 0, overlapSeconds = 0): boolean {
  if (audio.error || audio.seeking || audio.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
    return false
  const remaining = Number.isFinite(audio.duration) ? audio.duration - offset : Infinity
  const required = Math.min(remaining, Math.max(MIN_HANDOFF_BUFFER_SECONDS, overlapSeconds))
  try {
    return required > 0 && continuousBufferedSeconds(audio.buffered, offset) >= required
  } catch {
    return false
  }
}
