import { expect, it, vi } from 'vitest'
import { createAutoTransitionScheduler } from '../platform/web/auto-transition-scheduler'
import { createWebAudioBackend } from '../platform/web/audio-backend'
import type { Track } from '../core/types'

it('prepares the third song on the audible clock even after the native element has ended', () => {
  vi.useFakeTimers()
  const backend = createWebAudioBackend({ backgroundSafe: false, initialVolume: 1 })
  const channel = backend.active()
  const standby = backend.channels()[1]!
  const audio = backend.elementOf(channel)
  Object.defineProperties(audio, { ended: { value: true }, duration: { value: 110 } })
  Object.defineProperty(backend.elementOf(standby), 'duration', { value: 30 })
  audio.currentTime = 110
  let rendered = 10
  const clock = {
    update: vi.fn(),
    commit: vi.fn(),
    reset: vi.fn(),
    lookahead: () => 8,
    position: () => rendered,
    duration: () => 40,
    armed: () => false,
  }
  const track = (id: string): Track => ({ id, title: id, artist: '', kind: 'local', audioUrl: id })
  const next = track('third')
  const handoff = vi.fn()
  const output = {
    context: {} as AudioContext,
    input: {} as AudioNode,
    native: {} as AudioParam,
    snapshot: () => null,
  }
  const scheduler = createAutoTransitionScheduler({
    backend,
    clock,
    currentTrack: () => track('second'),
    nextTrack: () => next,
    nextSlot: () => ({ channel: standby, track: next }),
    ownsPlayback: () => true,
    busy: () => false,
    waiting: new Set([channel]),
    settings: () => ({
      preloadNextTrack: true,
      playMode: 'sequence',
      smoothTrackChange: true,
      autoTransitionMode: 'standard',
    }),
    isAlbumContinuation: () => true,
    mixAnalysis: () => ({ timeline: null }),
    displayTime: (ch) => ch.currentTime(),
    output: () => output,
    buffering: () => false,
    handoff,
    onEnd: vi.fn(),
  })
  try {
    scheduler.tick(channel)
    expect(clock.update).not.toHaveBeenCalled()
    rendered = 32
    vi.advanceTimersByTime(22000)
    expect(clock.update).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'second' }),
      expect.objectContaining({ url: 'third' }),
      8,
      undefined,
      false,
    )
    expect(handoff).not.toHaveBeenCalled()
  } finally {
    scheduler.cancel()
    backend.dispose()
    vi.useRealTimers()
  }
})
