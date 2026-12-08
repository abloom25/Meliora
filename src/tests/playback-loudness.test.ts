import { createApp, h, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { measurePlaybackGain } from '../core/audio/loudness'
import { usePlaybackLoudness } from '../composables/usePlaybackLoudness'
import { sharedAudioCache } from '../platform/web/beat-audio-cache'
import type { PlayerSettings, Track } from '../core/types'

describe('playback loudness', () => {
  it('compares audible windows across channels and never raises quiet or silent programmes', () => {
    const loud = new Float32Array(2000).fill(0.5, 1000)
    expect(measurePlaybackGain([loud, loud], 1000)).toBeCloseTo(0.252)
    expect(measurePlaybackGain([new Float32Array(100).fill(0.02)], 1000)).toBe(1)
    expect(measurePlaybackGain([new Float32Array(100)], 1000)).toBeNull()
  })
  it('keeps one album gain and switches to independent track gains without changing the master volume', async () => {
    const tracks: Track[] = ['a', 'b'].map((id) => ({
      id,
      audioUrl: '/' + id,
      title: id,
      artist: '',
      kind: 'local',
    }))
    for (const [index, track] of tracks.entries())
      sharedAudioCache.putPcm(track.audioUrl, {
        channels: [new Float32Array(8000).fill(index ? 0.25 : 0.5)],
        sampleRate: 8000,
      })
    const mode = ref<PlayerSettings['loudnessMode']>('off')
    let gain!: (source: string) => number
    const app = createApp({
      setup() {
        gain = usePlaybackLoudness({
          mode: () => mode.value,
          tracks: () => tracks,
          albumKey: () => 'same',
          current: ref(tracks[0]!),
          playing: ref(true),
          duration: ref(1),
          adjacent: ref([{ direction: 'next', source: '/b', durationSeconds: 1, title: 'b' }]),
          refresh: vi.fn(),
        })
        return () => h('div')
      },
    })
    app.mount(document.createElement('div'))
    try {
      mode.value = 'album'
      await vi.waitFor(() => expect(gain('/a')).toBeCloseTo(0.252))
      expect(gain('/b')).toBe(gain('/a'))
      mode.value = 'track'
      await vi.waitFor(() => expect(gain('/b')).toBeCloseTo(0.504))
      mode.value = 'off'
      await nextTick()
      expect(gain('/a')).toBe(1)
    } finally {
      app.unmount()
      sharedAudioCache.clear()
    }
  })
})
