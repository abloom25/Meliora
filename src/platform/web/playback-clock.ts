import type { AudioChannel } from '../../core/audio/backend'
import type { PlaybackClockState } from '../../core/audio/timeline'
import type { WebAudioBackend } from './audio-backend'
import type { TabPlaybackSnapshot } from './playback-sync'

/** Read the active source on demand, including after channel promotion or element replacement. */
export function createPlaybackClock(options: {
  backend: Pick<WebAudioBackend, 'active' | 'elementOf'>
  albumPosition: (audio: HTMLAudioElement) => number | null
  remote: () => Pick<
    TabPlaybackSnapshot,
    'position' | 'playing' | 'advancing' | 'playbackRate' | 'seeking'
  > | null
  detachedPosition: () => number | null
  playing: () => boolean
  localPlaying: () => boolean
  waiting: ReadonlySet<AudioChannel>
}) {
  const listeners = new Set<() => void>()
  let disposed = false

  function displayTime(channel: AudioChannel): number {
    return (
      channel.pendingSeekTime() ??
      options.albumPosition(options.backend.elementOf(channel)) ??
      channel.currentTime()
    )
  }

  function read(): PlaybackClockState {
    const shared = options.remote()
    if (shared)
      return {
        timeSeconds: shared.position,
        playing: shared.playing && shared.advancing,
        playbackRate: shared.playbackRate,
        seeking: shared.seeking,
      }
    const detached = options.detachedPosition()
    if (detached !== null)
      return { timeSeconds: detached, playing: false, playbackRate: 1, seeking: false }

    const channel = options.backend.active()
    const audio = options.backend.elementOf(channel)
    const albumPosition = options.albumPosition(audio)
    if (albumPosition !== null)
      return {
        timeSeconds: albumPosition,
        playing: !disposed && options.localPlaying(),
        playbackRate: 1,
        seeking: false,
      }
    const target = channel.pendingSeekTime()
    const seeking = target !== null || audio.seeking
    return {
      timeSeconds: target ?? channel.currentTime(),
      playing:
        !disposed &&
        !seeking &&
        options.playing() &&
        !audio.paused &&
        !audio.ended &&
        !options.waiting.has(channel) &&
        audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
      playbackRate: audio.playbackRate,
      seeking,
    }
  }

  return {
    read,
    displayTime,
    subscribe(listener: () => void) {
      if (!disposed) listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify() {
      for (const listener of listeners) listener()
    },
    dispose() {
      disposed = true
      listeners.clear()
    },
  }
}
