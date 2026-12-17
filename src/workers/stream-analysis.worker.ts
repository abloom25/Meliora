import {
  LIORA_BLOCK,
  LIORA_DELAY_FRAMES,
  LIORA_RATE,
  type LioraAssets,
} from '../core/analysis/liora'
import { createBasicStream } from '../core/analysis/beat-timeline'
import { createMixEdges } from '../core/analysis/stream-edges'
import {
  TIMELINE_HZ,
  ROW_WIDTH,
  type StreamAnalysisJob,
  type StreamRequest,
  type StreamResponse,
} from '../core/analysis/stream-analysis'
import type { BeatAnalysisMetrics } from '../core/analysis/beat-preanalysis-protocol'
import { openPackets, UnsupportedAudio } from '../core/audio/packet-reader'
import { decodePackets } from './audio-decoder'
import { createStereoResampler, PCM_BLOCK_FRAMES } from '../core/audio/resample'

function reply(message: StreamResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer })
}

// Exclusive worker ownership gives each job one decoder, one outstanding read
// and, only in Liora mode, one reusable linear memory. No raw audio is posted
// back to the renderer during streaming playback.
let waiting: ((bytes: Uint8Array<ArrayBuffer>) => void) | null = null
let yielding = false
function read(offset: number): Promise<Uint8Array<ArrayBuffer>> {
  if (yielding) throw new DOMException('Yield', 'AbortError')
  return new Promise((resolve) => {
    waiting = resolve
    reply({ type: 'read', offset })
  })
}

interface Engine {
  memory: WebAssembly.Memory
  _initialize(): void
  model(): number
  input(): number
  output(): number
  open(): number
  reset(): void
  process(frames: number): number
}
let engine: Engine | null = null
let continuation: { id: number; nextTick: number; inputFrame: number } | null = null

async function startEngine(assets: LioraAssets): Promise<Engine> {
  const { instance } = await WebAssembly.instantiate(assets.wasmBinary, {
    wasi_snapshot_preview1: {
      random_get(pointer: number, bytes: number): number {
        crypto.getRandomValues(new Uint8Array(wasm.memory.buffer, pointer, bytes))
        return 0
      },
    },
  })
  const wasm = instance.exports as unknown as Engine
  wasm._initialize()
  new Uint8Array(wasm.memory.buffer, wasm.model(), assets.model.byteLength).set(
    new Uint8Array(assets.model),
  )
  if (wasm.open() !== LIORA_DELAY_FRAMES) throw new Error('Liora 初始化失败，请检查本机模型')
  return wasm
}

/** A complete native decode is allowed only on the bounded compatibility
 * path. Its PCM is still fed to the exact same clock and analysis engine. */
async function feedAudio(
  job: StreamAnalysisJob,
  firstOutput: number,
  rate: number,
  accept: (stereo: Float32Array<ArrayBuffer>, at: number) => void,
  stop: () => boolean,
  metrics: BeatAnalysisMetrics,
): Promise<{ eof: boolean; nextFrame: number }> {
  const start = Math.max(0, firstOutput / rate - 0.01)
  const packets = job.pcm ? null : await openPackets(read, start, job.anchors, job.seekableBytes)
  const sourceRate = packets?.config.sampleRate ?? job.pcm!.sampleRate
  const resampler = createStereoResampler(sourceRate, rate, firstOutput, accept)
  let eof: boolean
  if (packets) {
    metrics.codec = '流式 · ' + packets.config.codec
    eof = await decodePackets(packets, resampler.push, stop, metrics)
  } else {
    metrics.codec = '兼容解码'
    const [left, right = left] = job.pcm!.channels
    if (!left || !right || left.length !== right.length) throw new Error('音频声道无效')
    for (
      let at = Math.floor(start * sourceRate);
      at < left.length && !stop();
      at += PCM_BLOCK_FRAMES
    ) {
      resampler.push(
        left.subarray(at, at + PCM_BLOCK_FRAMES),
        right.subarray(at, at + PCM_BLOCK_FRAMES),
        at,
      )
      if (at % (PCM_BLOCK_FRAMES * 12) < PCM_BLOCK_FRAMES)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    eof = !stop()
  }
  if (eof) resampler.finish()
  return { eof, nextFrame: resampler.nextFrame }
}

/** Patch boundaries overlap by one interpolation sample. The renderer never
 * receives a full-song copy for an incremental update. */
function publisher(job: StreamAnalysisJob, preview: boolean, from: number) {
  const end = Math.ceil(job.duration * TIMELINE_HZ)
  const rows = new Float32Array(ROW_WIDTH * 121)
  let start = job.firstTick
  let next = from
  let used = from > start ? 1 : 0
  // 基础预览先给出 100ms。Liora 一有可插值的正式结果就接管，
  // 后续按音频时间批量上报，不让每个解码包都触发一次页面和缓存更新。
  let batch = preview ? 7 : job.mode === 'liora' ? 2 : 16
  function publish(): void {
    if (used < 2) return
    const values = rows.slice(0, used * ROW_WIDTH)
    reply({ type: 'patch', preview, first: start, values }, [values.buffer])
    rows.copyWithin(0, (used - 1) * ROW_WIDTH, used * ROW_WIDTH)
    start += used - 1
    used = 1
    batch = job.mode === 'liora' ? 31 : 121
  }
  function row(values: Float32Array, base = 0): void {
    const tick = next++
    if (tick < job.firstTick || tick > end) return
    const p = used * ROW_WIDTH
    for (let i = 0; i < 4; i++) rows[p + i] = values[base + i]!
    // Liora's brightness already includes held notes. Mixing Meliora's
    // sustain overlay into it again would flatten the original contrast.
    rows[p + 4] = preview || job.mode === 'basic' ? values[base + 4]! : 0
    used++
    if (used >= batch) publish()
  }
  function finish(): void {
    const dark = new Float32Array(ROW_WIDTH)
    while (next <= end) row(dark)
    publish()
  }
  return {
    row,
    publish,
    finish,
    get next() {
      return next
    },
  }
}

async function analyse(job: StreamAnalysisJob): Promise<void> {
  const started = performance.now()
  const metrics: BeatAnalysisMetrics = {
    initializationMs: 0,
    inferenceMs: 0,
    sessionReused: false,
    totalMs: 0,
    pcmBytes: 0,
  }
  const useLiora = job.mode === 'liora'
  const rate = useLiora ? LIORA_RATE : 48000
  if (useLiora) {
    metrics.backend = 'wasm'
    metrics.sessionReused = !!engine
    if (!engine) {
      if (!job.assets) throw new Error('请先在本机下载 Liora')
      engine = await startEngine(job.assets)
      metrics.initializationMs = performance.now() - started
    }
    delete job.assets
    metrics.engineBytes = engine.memory.buffer.byteLength
  }
  const wasm = useLiora ? engine : null
  const resume =
    wasm && !job.pcm && continuation?.id === job.id && continuation.nextTick === job.firstTick + 1
      ? continuation
      : null
  continuation = null
  const first = resume?.nextTick ?? Math.max(0, job.firstTick - (useLiora ? 8 : 6) * TIMELINE_HZ)
  const firstFrame = resume?.inputFrame ?? first * (rate / TIMELINE_HZ)
  if (wasm && !resume) wasm.reset()
  const formal = publisher(job, false, first)
  const preview = wasm && job.preview && !resume ? publisher(job, true, first) : null
  let basic = preview || !wasm ? createBasicStream(rate, (preview ?? formal).row) : null
  const input = wasm ? new Float32Array(wasm.memory.buffer, wasm.input(), LIORA_BLOCK * 2) : null
  const edges = job.mix
    ? createMixEdges(
        rate,
        firstFrame === 0,
        job.targetTick >= Math.floor((job.duration - 1) * TIMELINE_HZ),
      )
    : null
  const lastTick = Math.ceil(job.duration * TIMELINE_HZ)
  function process(frames: number): void {
    if (!wasm) return
    const count = wasm.process(frames)
    if (count < 0) throw new Error('Liora 分析中断，请重新构建高亮')
    if (!count) return
    const values = new Float32Array(wasm.memory.buffer, wasm.output(), count * 4)
    for (let i = 0; i < count; i++) formal.row(values, i * 4)
    if (formal.next > job.firstTick + TIMELINE_HZ * 5) basic = null
  }
  const stop = (): boolean =>
    yielding || (job.targetTick < lastTick && formal.next > job.targetTick)
  const feed = (stereo: Float32Array<ArrayBuffer>): void => {
    const begin = performance.now()
    edges?.push(stereo)
    basic?.push(stereo)
    if (input) {
      input.set(stereo)
      process(stereo.length / 2)
    }
    metrics.inferenceMs += performance.now() - begin
  }
  const result = await feedAudio(job, firstFrame, rate, feed, stop, metrics)
  metrics.processedSeconds = (result.nextFrame - firstFrame) / rate
  if (result.eof) {
    if (result.nextFrame === firstFrame || result.nextFrame / rate < job.duration - 0.35)
      throw new UnsupportedAudio()
    const begin = performance.now()
    basic?.finish()
    preview?.publish()
    if (wasm) process(0)
    formal.finish()
    metrics.inferenceMs += performance.now() - begin
  } else {
    formal.publish()
    if (wasm && !job.pcm && formal.next > job.firstTick + 1)
      continuation = { id: job.id, inputFrame: result.nextFrame, nextTick: formal.next }
  }
  const mix = edges?.finish(result.eof)
  metrics.totalMs = performance.now() - started
  // Only the compatibility path owns decoded song buffers. Transfer them
  // back for the bounded native cache without cloning the underlying data.
  const pcm = job.pcm
  reply(
    { type: 'done', metrics, anchors: job.anchors, mix, pcm },
    pcm ? [...new Set(pcm.channels.map((c) => c.buffer as ArrayBuffer))] : [],
  )
}

self.onmessage = (event: MessageEvent<StreamRequest>): void => {
  const request = event.data
  if (request.type === 'bytes') {
    const deliver = waiting
    waiting = null
    deliver?.(request.data)
    return
  }
  if (request.type === 'yield') {
    yielding = true
    return
  }
  yielding = false
  void analyse(request).catch((error: unknown) => {
    continuation = null
    if (yielding) {
      reply({
        type: 'done',
        anchors: request.anchors,
        metrics: {
          totalMs: 0,
          inferenceMs: 0,
          initializationMs: 0,
          sessionReused: false,
          backend: engine ? 'wasm' : undefined,
          engineBytes: engine?.memory.buffer.byteLength,
        },
      })
    } else if (error instanceof UnsupportedAudio) reply({ type: 'unsupported' })
    else
      reply({
        type: 'error',
        message:
          error instanceof Error && /[\u3400-\u9fff]/.test(error.message)
            ? error.message
            : '流式音频分析失败，播放不受影响',
      })
  })
}
