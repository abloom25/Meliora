import { shouldStartAutoCrossfade } from '../../core/audio/timeline'
import type { AudioChannel } from '../../core/audio/backend'
import {
  createMixPlanner,
  MIX_LOOKAHEAD_SECONDS,
  type MixAnalysis,
  type MixTransition,
} from '../../core/audio/smart-mix'
import type { PlayerSettings, Track } from '../../core/types'
import type { AlbumClockOutput, createAlbumClock } from './album-clock'
import type { WebAudioBackend } from './audio-backend'
import { hasHandoffBuffer } from './audio-buffer'

interface SchedulerOptions {
  backend: Pick<WebAudioBackend, 'active' | 'elementOf' | 'supportsOverlap'>
  clock: Pick<
    ReturnType<typeof createAlbumClock>,
    'lookahead' | 'armed' | 'position' | 'duration' | 'update' | 'commit' | 'reset'
  >
  currentTrack: () => Track | null
  nextTrack: () => Track | null
  nextSlot: () => { track: Track | null; channel: AudioChannel }
  ownsPlayback: () => boolean
  busy: () => boolean
  waiting: ReadonlySet<AudioChannel>
  settings: () => Pick<
    PlayerSettings,
    'smoothTrackChange' | 'autoTransitionMode' | 'preloadNextTrack' | 'playMode'
  >
  isAlbumContinuation: (target: Track) => boolean
  mixAnalysis: (source: string) => MixAnalysis
  displayTime: (channel: AudioChannel) => number
  output?: (audio: HTMLAudioElement) => AlbumClockOutput | null
  buffering: () => boolean
  handoff: (target: Track, mix?: MixTransition, clockHandoff?: boolean) => void
  onEnd: () => void
}

/** One media-clock alarm for the next album boundary or mix cue. PCM rendering
 * stays on the audio clock and calls boundary() when its scheduled handoff arrives. */
export function createAutoTransitionScheduler(options: SchedulerOptions) {
  const { backend, clock } = options
  const planner = createMixPlanner()
  let standardStarted = false
  let alarm: { id: number; position: number } | null = null

  function cancel() {
    if (alarm) window.clearTimeout(alarm.id)
    alarm = null
    planner.reset()
    standardStarted = false
  }

  function matches(target: Track, loaded: Track | null) {
    return loaded?.id === target.id && loaded.audioUrl === target.audioUrl
  }

  function eligible() {
    const settings = options.settings()
    return (
      settings.preloadNextTrack &&
      settings.playMode !== 'single' &&
      !options.busy() &&
      options.ownsPlayback() &&
      backend.supportsOverlap()
    )
  }

  function wakeAt(channel: AudioChannel, position: number, delay: number) {
    const wakePosition = position + delay
    // Keep an earlier wakeup, but move it forward if new analysis brings the cue closer.
    if (alarm && alarm.position <= wakePosition + 0.001) return
    if (alarm) window.clearTimeout(alarm.id)
    const id = window.setTimeout(() => {
      alarm = null
      tick(channel, position)
    }, delay * 1000)
    alarm = { id, position: wakePosition }
  }

  function ended(element: HTMLAudioElement) {
    if (backend.elementOf(backend.active()) === element && options.ownsPlayback()) options.onEnd()
  }

  function boundary(from: HTMLAudioElement, to: HTMLAudioElement, mix?: MixTransition) {
    const current = options.currentTrack()
    const target = options.nextTrack()
    const slot = options.nextSlot()
    const active = backend.elementOf(backend.active()) === from
    // The native element can already be ended while the PCM tail is audible.
    if (
      active &&
      eligible() &&
      current &&
      target &&
      matches(target, slot.track) &&
      backend.elementOf(slot.channel) === to &&
      slot.channel.canStart() &&
      (mix
        ? options.settings().autoTransitionMode === 'smart-mix' &&
          !options.isAlbumContinuation(target)
        : options.isAlbumContinuation(target)) &&
      clock.commit(from, to, current.audioUrl, target.audioUrl)
    ) {
      options.handoff(target, mix, true)
      return
    }
    clock.reset()
    if (from.ended) ended(from)
  }

  function tick(channel: AudioChannel, previousPosition?: number): void {
    const settings = options.settings()
    const smart = settings.autoTransitionMode === 'smart-mix'
    if (channel !== backend.active() || !eligible()) return
    const audio = backend.elementOf(channel)
    const rendered = clock.position(audio)
    const total = (rendered === null ? null : clock.duration(audio)) ?? channel.duration()
    if (!total) return
    const slot = options.nextSlot()
    const nextDuration = slot.channel.duration() ?? 0
    const lead = clock.lookahead(nextDuration)
    const position = rendered ?? channel.currentTime()
    const remaining = total - position
    const windowSeconds = lead + (smart ? MIX_LOOKAHEAD_SECONDS : 0)
    // PCM keeps advancing even if its muted media element stops emitting timeupdate.
    if (clock.armed(audio)) return
    if (remaining > windowSeconds) {
      if (rendered !== null) wakeAt(channel, position, remaining - windowSeconds)
      return
    }
    const target = options.nextTrack()
    if (!target) return
    const album = options.isAlbumContinuation(target)
    if (rendered !== null && remaining > 0)
      wakeAt(channel, position, Math.max(0.05, Math.min(0.25, remaining)))
    if (album && remaining > lead) return

    const track = options.currentTrack()
    if (
      !track ||
      !matches(target, slot.track) ||
      (rendered === null && channel.ended()) ||
      channel.pendingSeekTime() !== null ||
      (rendered === null && options.waiting.has(channel))
    )
      return

    const standby = backend.elementOf(slot.channel)
    if (!album && !smart) {
      if (
        shouldStartAutoCrossfade(position, total, {
          smoothTrackChange: settings.smoothTrackChange,
          nextTrackReady: slot.channel.canStart(),
          alreadyStarted: standardStarted,
          supportsOverlap: backend.supportsOverlap(),
        }) &&
        hasHandoffBuffer(standby)
      ) {
        standardStarted = true
        options.handoff(target)
      }
      return
    }
    if ((rendered === null && (audio.paused || audio.seeking)) || audio.playbackRate !== 1) return
    const mix = album
      ? undefined
      : (planner.select(
          {
            source: track.audioUrl,
            duration: total,
            analysis: options.mixAnalysis(track.audioUrl),
          },
          {
            source: target.audioUrl,
            duration: nextDuration,
            analysis: options.mixAnalysis(target.audioUrl),
          },
          position,
        ) ?? undefined)
    if (!album && !mix) return
    const buffered = hasHandoffBuffer(standby, mix?.offset, mix?.seconds) && slot.channel.canStart()
    const delay = mix ? mix.startAt - position : remaining
    const prepare = mix ? delay > 0.035 && delay <= lead : standby.duration > 0 && remaining >= 0.12
    if (prepare && options.output && !options.buffering()) {
      const from = options.output(audio)
      const to = options.output(standby)
      if (from && to) {
        clock.update(
          { element: audio, url: track.audioUrl, output: from },
          { element: standby, url: target.audioUrl, output: to },
          remaining,
          mix,
          buffered,
        )
        if (clock.armed(audio)) return
      }
    }
    if (
      !buffered ||
      (mix ? standby.readyState < HTMLMediaElement.HAVE_FUTURE_DATA : rendered !== null)
    )
      return
    if (delay <= (mix ? 0.012 : 0.008)) {
      options.handoff(target, mix)
      return
    }

    if (mix && standby.paused && Math.abs(options.displayTime(slot.channel) - mix.offset) > 0.01)
      slot.channel.seek(mix.offset)
    // Only rearm after the media clock has advanced. A stalled element waits for
    // its next timeupdate instead of repeatedly waking on the wall clock.
    if (
      delay <= (mix ? 0.5 : 0.6) &&
      (previousPosition === undefined || position > previousPosition + 0.001)
    ) {
      wakeAt(channel, position, mix ? delay : delay - 0.005)
    }
  }

  return { tick, cancel, boundary, ended }
}
