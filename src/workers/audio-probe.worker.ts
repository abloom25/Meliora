import { createPlaybackMeter } from '../core/audio/loudness'
import { openPackets, UnsupportedAudio, type PacketSource } from '../core/audio/packet-reader'
import {
  MAX_ALBUM_SAMPLES,
  type ProbeJob,
  type ProbeRequest,
  type ProbeResponse,
} from '../core/audio/audio-probe'
import { combineMixEdges, createMixEdges } from '../core/analysis/stream-edges'
import { createStereoResampler, PCM_BLOCK_FRAMES } from '../core/audio/resample'
import { decodePackets } from './audio-decoder'

function send(message: ProbeResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer })
}
let deliver: ((bytes: Uint8Array<ArrayBuffer>) => void) | undefined
function read(offset: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve) => {
    deliver = resolve
    send({ type: 'read', offset })
  })
}

// The playback graph needs a single AudioBuffer for the next gapless track.
// Fill it incrementally, transfer bounded planar blocks, and apply backpressure
// if the renderer is behind. Tail alignment only requests the final four seconds.
let inFlight = 0
let resume: (() => void) | undefined
function drain(): Promise<void> | undefined {
  if (inFlight >= 2)
    return new Promise((resolve) => {
      resume = resolve
    })
}

async function album(job: ProbeJob, source: PacketSource): Promise<void> {
  if (!source.samples) throw new UnsupportedAudio()
  const channels = source.config.numberOfChannels
  const rate = job.sampleRate
  const total = Math.round((source.samples * rate) / source.config.sampleRate)
  const firstFrame = job.goal === 'tail' ? Math.max(0, total - 4 * rate) : 0
  const length = total - firstFrame
  if (
    Math.abs(total / rate - job.duration) > 0.25 ||
    length * channels > MAX_ALBUM_SAMPLES ||
    length < 1
  )
    throw new UnsupportedAudio()
  send({ type: 'layout', channels, firstFrame, length })
  let block: Float32Array<ArrayBuffer>[] = []
  let size = 0
  let written = 0
  const resampler = createStereoResampler(source.config.sampleRate, rate, firstFrame, (samples) => {
    for (let f = 0; f < samples.length; f += 2) {
      if (written >= length) throw new UnsupportedAudio()
      if (size === 0)
        block = Array.from(
          { length: channels },
          () => new Float32Array(Math.min(PCM_BLOCK_FRAMES, length - written)),
        )
      block[0]![size] = samples[f]!
      if (channels === 2) block[1]![size] = samples[f + 1]!
      written++
      if (++size === block[0]!.length) {
        inFlight++
        send(
          { type: 'pcm', data: block },
          block.map((c) => c.buffer),
        )
        size = 0
      }
    }
  })
  await decodePackets(source, resampler.push, () => false, {}, drain)
  resampler.finish()
  if (written !== length) throw new UnsupportedAudio()
  send({ type: 'result', anchors: job.anchors })
}

async function probe(job: ProbeJob): Promise<void> {
  const start = job.goal === 'tail' ? Math.max(0, job.duration - 4.5) : 0
  const source = await openPackets(
    read,
    start,
    job.anchors,
    job.seekableBytes,
    job.goal === 'album' || job.goal === 'tail',
  )
  const rate = source.config.sampleRate
  if (job.goal === 'album' || job.goal === 'tail') return album(job, source)
  if (job.goal === 'gain') {
    const length = source.samples ?? Math.round(job.duration * rate)
    const meter = createPlaybackMeter(length, rate)
    let end = 0
    await decodePackets(
      source,
      (a, b, first) => {
        meter.push(a === b ? [a] : [a, b], first)
        end = first + a.length
      },
      () => end >= length,
    )
    if (Math.abs(end - length) > rate * 0.35) throw new UnsupportedAudio()
    send({ type: 'result', gain: meter.finish(), anchors: job.anchors })
    return
  }

  // Checkpoints created before smart mixing was enabled need only their edges.
  // Skip middle packets without sending them to the decoder.
  const split = job.duration > 40
  const edges = createMixEdges(48000, true, !split)
  const intro = createStereoResampler(rate, 48000, 0, (stereo) => edges.push(stereo))
  const eof = await decodePackets(source, intro.push, () => split && intro.nextFrame >= 15 * 48000)
  if (eof) intro.finish()
  let mix = edges.finish(eof)
  if (split && !eof) {
    const at = Math.max(0, job.duration - 24.5)
    const packets = await openPackets(read, at - 0.01, job.anchors, job.seekableBytes)
    const tail = createMixEdges(48000, false, true)
    const outro = createStereoResampler(rate, 48000, Math.floor(at * 48000), (stereo) =>
      tail.push(stereo),
    )
    await decodePackets(packets, outro.push, () => false)
    outro.finish()
    if (outro.nextFrame / 48000 < job.duration - 0.35) throw new UnsupportedAudio()
    mix = combineMixEdges(mix, tail.finish(true))
  }
  send({ type: 'result', mix, anchors: job.anchors })
}

self.onmessage = (event: MessageEvent<ProbeRequest>): void => {
  const job = event.data
  if (job.type === 'bytes') {
    const resolve = deliver
    deliver = undefined
    resolve?.(job.data)
  } else if (job.type === 'copied') {
    inFlight--
    if (inFlight < 2) {
      resume?.()
      resume = undefined
    }
  } else
    void probe(job).catch((error: unknown) => {
      send(error instanceof UnsupportedAudio ? { type: 'unsupported' } : { type: 'error' })
    })
}
