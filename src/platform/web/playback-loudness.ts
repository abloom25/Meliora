import { probeAudio } from './audio-probe'
import { STREAM_DURATION_LIMIT } from '../../core/analysis/stream-analysis'
import { measurePlaybackGain } from '../../core/audio/loudness'
import { sharedAudioCache } from './beat-audio-cache'
import { decodeAudioSource, readAudio } from './audio-source'

const byteLimit = 24 * 1024 * 1024
export async function readPlaybackGain(
  source: string,
  duration: number,
  signal: AbortSignal,
): Promise<number | null> {
  signal.throwIfAborted()
  const pcm = sharedAudioCache.peekPcm(source)
  if (pcm) return measurePlaybackGain(pcm.channels, pcm.sampleRate)
  if (!(duration > 0 && duration <= STREAM_DURATION_LIMIT)) return null
  const streamed = await probeAudio(source, duration, signal, 'gain', { maxAudioBytes: byteLimit })
  if (streamed) return streamed.gain ?? null
  // Bound both compressed transfers and the expected stereo decode allocation.
  if (!(duration > 0 && duration * 48000 * 2 <= 32 * 1024 * 1024)) return null
  const encoded =
    sharedAudioCache.readEncoded(source) ??
    (await readAudio(source, signal, () => {}, { maxAudioBytes: byteLimit }))
  if (encoded.byteLength > byteLimit) return null
  const audio = await decodeAudioSource(encoded, signal)
  signal.throwIfAborted()
  return measurePlaybackGain(
    Array.from({ length: Math.min(audio.numberOfChannels, 2) }, (_, i) => audio.getChannelData(i)),
    audio.sampleRate,
  )
}
