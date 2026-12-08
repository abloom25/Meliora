import type { BeatTimeRange } from './beat-timeline'
import type { MixTransition, ActiveMix } from '../audio/smart-mix'
import type { PlaybackResourcePressure } from '../playback/resource-budget'

export type DebugTab = 'beat' | 'playback' | 'preload' | 'lyrics' | 'runtime'

export interface PlaybackDebug {
  phase:
    | 'idle'
    | 'following'
    | 'retrying'
    | 'seeking'
    | 'waiting'
    | 'starting'
    | 'playing'
    | 'paused'
    | 'ended'
    | 'failed'
  title: string | null
  channelId: string
  bufferedAhead: number | null
  readyState: number
  rate: number
  pcm: boolean
  sampleRate: number | null
  pressure: PlaybackResourcePressure | null
  nextTitle: string | null
  transitionMode: 'album' | 'smart-mix' | 'standard' | 'off' | 'single' | 'compatible'
  lead: number | null
  cue: MixTransition | null
  mix: ActiveMix | null
}

/** A read-only snapshot of a real preload channel; never contains its audio URL. */
export interface AudioPreloadDebug {
  direction: 'previous' | 'next'
  channelId: string
  trackId: string | null
  title: string | null
  artist: string | null
  phase: 'empty' | 'loading' | 'ready' | 'error' | 'protected'
  currentTimeSeconds: number
  durationSeconds: number | null
  canStart: boolean
  failed: boolean
  bufferedRanges: readonly BeatTimeRange[]
  readyState: number
  networkState: number
  error: string | null
}
