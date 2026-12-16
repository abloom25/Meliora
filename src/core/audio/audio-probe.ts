import type { AudioAnchor } from './packet-reader'
import type { MixSilence } from './smart-mix'

export const MAX_ALBUM_SAMPLES = 32 * 1024 * 1024
export type ProbeGoal = 'album' | 'tail' | 'gain' | 'edges'
export interface ProbeJob {
  type: 'probe'
  goal: ProbeGoal
  duration: number
  sampleRate: number
  anchors: AudioAnchor[]
  seekableBytes?: number
}
export type ProbeRequest =
  | ProbeJob
  | { type: 'bytes'; data: Uint8Array<ArrayBuffer> }
  | { type: 'copied' }
export type ProbeResponse =
  | { type: 'read'; offset: number }
  | { type: 'layout'; channels: number; firstFrame: number; length: number }
  | { type: 'pcm'; data: Float32Array<ArrayBuffer>[] }
  | { type: 'result'; anchors: AudioAnchor[]; gain?: number | null; mix?: MixSilence }
  | { type: 'unsupported' }
  | { type: 'error' }
