import { computed, watch, type Ref } from 'vue'
import type { PlayerSettings, Track } from '../core/types'
import type { BeatPreloadTarget } from '../core/analysis/beat-timeline'
import { readPlaybackGain } from '../platform/web/playback-loudness'

export function usePlaybackLoudness(options: {
  mode: () => PlayerSettings['loudnessMode']
  tracks: () => readonly Track[]
  albumKey: (track: Track) => string | undefined
  current: Readonly<Ref<Track | null>>
  playing: Readonly<Ref<boolean>>
  duration: Readonly<Ref<number>>
  adjacent: Readonly<Ref<readonly BeatPreloadTarget[]>>
  refresh: () => void
}) {
  const gains = new Map<string, number | null>()
  const albumGains = new Map<string, number>()
  const groups = computed(
    () =>
      new Map(
        options.mode() === 'album'
          ? options.tracks().map((track) => [track.audioUrl, options.albumKey(track)] as const)
          : [],
      ),
  )
  function sourceGain(source: string): number {
    if (options.mode() === 'off') return 1
    const group = groups.value.get(source)
    return (group ? albumGains.get(group) : gains.get(source)) ?? 1
  }
  const next = computed(() => options.adjacent.value.find((target) => target.direction === 'next'))
  watch(
    [options.mode, options.playing, options.current, options.duration, next, groups],
    async ([mode, , , , , currentGroups], [previousMode, , , , , previousGroups], onCleanup) => {
      if (mode !== previousMode || currentGroups !== previousGroups) options.refresh()
      if (options.mode() === 'off' || !options.playing.value) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const candidates = [
        { source: options.current.value?.audioUrl, duration: options.duration.value },
        { source: next.value?.source, duration: next.value?.durationSeconds },
      ]
      for (const { source, duration } of candidates) {
        if (!source || !duration || controller.signal.aborted) continue
        const group = groups.value.get(source)
        if (group && albumGains.has(group)) continue
        if (!gains.has(source)) {
          let gain: number | null
          try {
            gain = await readPlaybackGain(source, duration, controller.signal)
          } catch {
            // A temporary network failure can be retried on the next playback.
            continue
          }
          if (controller.signal.aborted) return
          if (gains.size >= 1024) gains.delete(gains.keys().next().value!)
          gains.set(source, gain)
        }
        const gain = gains.get(source)
        if (group && gain != null) {
          if (albumGains.size >= 512) albumGains.delete(albumGains.keys().next().value!)
          albumGains.set(group, gain)
        }
        options.refresh()
      }
    },
    { flush: 'post' },
  )
  return sourceGain
}
