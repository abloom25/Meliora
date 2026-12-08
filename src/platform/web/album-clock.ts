import { matchWaveform } from '../../core/audio/waveform-alignment'
import { AudioNetworkError, readAlbumAudio } from './audio-source'
import { equalPowerGains, type MixTransition } from '../../core/audio/smart-mix'

export interface AlbumClockOutput {
  context: AudioContext
  input: AudioNode
  native: AudioParam
  snapshot(): { time: number; samples: Float32Array } | null
}

interface Track {
  element: HTMLAudioElement
  url: string
  output: AlbumClockOutput
}

interface Voice {
  track: Track
  source: AudioBufferSourceNode
  gain: GainNode
  level: GainNode
  start: number
  end: number
  origin: number
}

interface Pair {
  from: Track
  to: Track
  abort: AbortController
  tail?: Awaited<ReturnType<typeof readAlbumAudio>>
  next?: AudioBuffer
  intro?: Voice
  mixing: boolean
  started: number
  loading: boolean
  retryAt?: number
  retried: boolean
}

const fadeIn = Float32Array.from({ length: 129 }, (_, i) => equalPowerGains(i / 128).incoming)
const fadeOut = Float32Array.from({ length: 129 }, (_, i) => equalPowerGains(i / 128).outgoing)

/** Media elements retain transport controls. The rendering clock owns album
 * boundaries and both gain envelopes of a scheduled smart mix. */
export function createAlbumClock(
  onBoundary: (from: HTMLAudioElement, to: HTMLAudioElement, mix?: MixTransition) => void,
  onEnd: (element: HTMLAudioElement) => void,
  read = readAlbumAudio,
  events: {
    status?: (text: string) => void
    mixProgress?: (progress: number) => void
    sourceGain?: (source: string) => number
  } = {},
) {
  let current: Voice | null = null
  let pair: Pair | null = null
  let volume = 1
  const voices = new Set<Voice>()
  let context: AudioContext | null = null
  let secondsPerMediaSecond = 0.06
  let state = ''
  let mix: {
    from: Track
    to: Track
    plan: MixTransition
    start: number
    outgoing: Voice | null
    committed: boolean
  } | null = null
  let presentationTimer: number | undefined

  function status(text: string) {
    if (state === text) return
    state = text
    events.status?.(text)
  }

  function lookahead(duration = 240) {
    const seconds = duration > 0 && Number.isFinite(duration) ? duration : 240
    return Math.min(90, Math.max(8, 5 + 1.6 * secondsPerMediaSecond * seconds))
  }

  function observePreparation(task: Pair) {
    const seconds = (performance.now() - task.started) / 1000
    const rate = seconds / Math.max(1, task.to.element.duration)
    // React immediately to slower sources and decay gradually after cache hits.
    if (Number.isFinite(rate))
      secondsPerMediaSecond = Math.max(rate, 0.8 * secondsPerMediaSecond + 0.2 * rate)
    return seconds
  }

  function clearMix() {
    window.clearTimeout(presentationTimer)
    if (!mix) return
    if (mix.committed) {
      mix.from.element.pause()
      if (mix.outgoing) stop(mix.outgoing)
    }
    mix.from.output.native.cancelScheduledValues(0)
    mix.from.output.native.value = 1
    mix = null
  }

  // The timer publishes metadata and progress only. Both gain envelopes and the
  // incoming source have already been scheduled on the rendering thread.
  function presentMix() {
    if (!mix) return
    const elapsed = mix.to.output.context.currentTime - mix.start
    if (elapsed >= 0 && !mix.committed) onBoundary(mix.from.element, mix.to.element, mix.plan)
    if (!mix) return
    if (elapsed >= 0 && mix.committed) {
      const progress = Math.min(1, elapsed / mix.plan.seconds)
      if (progress === 1) clearMix()
      events.mixProgress?.(progress)
      if (!mix) return
    }
    presentationTimer = window.setTimeout(
      presentMix,
      elapsed < 0 ? Math.max(8, -elapsed * 1000) : 32,
    )
  }

  function stateChanged() {
    if (context?.state === 'running') return
    const element = current?.track.element
    reset()
    if (element?.ended) onEnd(element)
  }

  function stop(voice: Voice) {
    voice.source.onended = null
    voice.source.stop()
    voice.source.disconnect()
    voice.gain.disconnect()
    voice.level.disconnect()
    voices.delete(voice)
    const gate = voice.track.output.native
    gate.cancelScheduledValues(0)
    gate.value = 1
  }

  function reset() {
    const wasMixing = mix?.committed
    clearMix()
    if (wasMixing) events.mixProgress?.(1)
    pair?.abort.abort()
    if (pair?.intro) stop(pair.intro)
    pair = null
    if (current) stop(current)
    current = null
    context?.removeEventListener('statechange', stateChanged)
    context = null
    status('')
  }

  // Keep an already audible PCM tail running to its real end. Resetting the
  // entire renderer here would jump back to the native element's clock.
  function cancelNext() {
    if (!pair || mix?.committed) return
    if (mix) {
      clearMix()
      if (current) {
        current.gain.gain.cancelScheduledValues(0)
        current.gain.gain.value = 1
        current.track.output.native.value = 0
      }
    }
    pair.abort.abort()
    if (pair.intro) stop(pair.intro)
    pair = null
    status('')
  }

  function launch(
    track: Track,
    buffer: AudioBuffer,
    frame: number,
    when: number,
    origin: number,
    fade: boolean,
  ): Voice {
    const { input, native } = track.output
    if (!context) {
      context = track.output.context
      context.addEventListener('statechange', stateChanged)
    }
    const level = context.createGain()
    level.gain.value = volume * (events.sourceGain?.(track.url) ?? 1)
    level.connect(input)
    const gain = context.createGain()
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    gain.connect(level)
    const voice = {
      track,
      source,
      gain,
      level,
      start: when,
      end: when + (buffer.length - frame) / buffer.sampleRate,
      origin,
    }
    voices.add(voice)
    source.onended = () => {
      if (voice !== current) return
      if (mix && track.element === mix.from.element) return
      if (pair?.intro) onBoundary(track.element, pair.to.element)
      else onEnd(track.element)
    }
    source.start(when, frame / buffer.sampleRate)
    if (fade) {
      // Change the renderer inside the outgoing track. Its final samples and the
      // incoming attack both play at unity, without a fade across the track cut.
      gain.gain.setValueAtTime(0, when)
      gain.gain.linearRampToValueAtTime(1, when + 0.012)
      native.setValueAtTime(1, when)
      native.linearRampToValueAtTime(0, when + 0.012)
    } else native.setValueAtTime(0, context.currentTime)
    return voice
  }

  function prepare(task: Pair, remaining: number) {
    const { from, to } = task
    task.started = performance.now()
    task.loading = true
    const lead = Math.round(remaining)
    let phase: 'read' | 'decode' = 'read'
    const progress = (next: 'read' | 'decode') => {
      phase = next
      if (pair === task)
        status(
          `${task.retried ? '重新准备 · ' : ''}提前 ${lead} 秒准备 · ${phase === 'read' ? '读取音源' : '解码音频'}`,
        )
    }
    progress('read')
    const { signal } = task.abort
    void (async () => {
      // Bound the two simultaneous playback buffers separately from analysis.
      const active = current?.source.buffer
      const heldSamples = active ? active.length * active.numberOfChannels : 0
      if (heldSamples + to.element.duration * to.output.context.sampleRate * 2 > 48 * 1024 * 1024) {
        status('超出双轨内存预算')
        return
      }
      if (!current && !task.mixing && !task.tail)
        task.tail = await read(
          from.url,
          from.element.duration,
          from.output.context,
          true,
          signal,
          progress,
        )
      signal.throwIfAborted()
      const next = await read(
        to.url,
        to.element.duration,
        to.output.context,
        false,
        signal,
        progress,
      )
      signal.throwIfAborted()
      task.next = next.buffer
      status(`准备完成，耗时 ${observePreparation(task).toFixed(1)} 秒`)
    })()
      .catch((error: unknown) => {
        if (signal.aborted || task !== pair) return
        if (error instanceof AudioNetworkError && !task.retried) {
          task.retryAt = performance.now() + 1000
        }
        const message = error instanceof Error ? error.message : ''
        status(
          /budget/.test(message)
            ? '超出单轨内存预算'
            : /match/.test(message)
              ? '解码格式或时长不匹配'
              : phase === 'read'
                ? '音源读取失败'
                : '音频解码失败',
        )
      })
      .finally(() => {
        task.loading = false
      })
  }

  function update(from: Track, to: Track, remaining: number, plan?: MixTransition, canArm = true) {
    if (mix) return
    if (
      pair &&
      (pair.from.url !== from.url ||
        pair.to.url !== to.url ||
        pair.from.element !== from.element ||
        pair.to.element !== to.element ||
        pair.mixing !== !!plan)
    )
      reset()
    if (!pair) {
      const task: Pair = {
        from,
        to,
        abort: new AbortController(),
        mixing: !!plan,
        started: performance.now(),
        loading: true,
        retried: false,
      }
      pair = task
      prepare(task, remaining)
      return
    }
    if (
      pair.retryAt !== undefined &&
      !pair.loading &&
      performance.now() >= pair.retryAt &&
      navigator.onLine !== false
    ) {
      const position = current
        ? current.origin + current.track.output.context.currentTime - current.start
        : from.element.currentTime
      const secondsLeft = plan ? plan.startAt - position : remaining
      // Leave time for both the estimated preparation and the renderer's reservation.
      if (secondsLeft >= Math.max(2, lookahead(to.element.duration) - 4)) {
        pair.retryAt = undefined
        pair.retried = true
        prepare(pair, remaining)
      }
    }
    if (!pair.next || pair.intro || !canArm) return
    const ctx = from.output.context
    if (ctx !== to.output.context || ctx.state !== 'running') return
    try {
      if (plan) {
        const position = current
          ? current.origin + ctx.currentTime - current.start
          : from.element.currentTime
        const delay = plan.startAt - position
        if (delay > 1 || delay < 0.035 || plan.offset + plan.seconds > pair.next.duration) return
        const start = Math.ceil((ctx.currentTime + delay) * ctx.sampleRate) / ctx.sampleRate
        const frame = Math.round(plan.offset * pair.next.sampleRate)
        pair.intro = launch(to, pair.next, frame, start, frame / pair.next.sampleRate, false)
        mix = { from, to, plan, start, committed: false, outgoing: current }
        const outgoingGain = current?.gain.gain ?? from.output.native
        outgoingGain.setValueCurveAtTime(fadeOut, start, plan.seconds)
        pair.intro.gain.gain.setValueCurveAtTime(fadeIn, start, plan.seconds)
        pair.next = undefined
        status('已预约混音')
        presentMix()
        return
      }
      if (remaining > 2.5 || remaining < 0.12) return
      if (!current) {
        if (!pair.tail) return
        const { buffer, firstFrame } = pair.tail
        const rate = buffer.sampleRate
        const probe = from.output.snapshot()
        if (!probe) return
        const matched = matchWaveform(
          buffer.getChannelData(0),
          buffer.numberOfChannels === 2 ? buffer.getChannelData(1) : null,
          rate,
          probe.samples,
          Math.round(from.element.currentTime * rate) - firstFrame,
        )
        if (matched === null) {
          status('曲尾波形未可靠对齐')
          return
        }
        const when = (Math.ceil(ctx.currentTime * rate) + Math.ceil(0.025 * rate)) / rate
        const frame = matched + Math.round((when - probe.time) * rate)
        if (frame < 0 || frame + 0.04 * rate >= buffer.length) return
        current = launch(from, buffer, frame, when, (frame + firstFrame) / rate, true)
      }
      if (current.end - ctx.currentTime < 0.035) return
      pair.intro = launch(to, pair.next, 0, current.end, 0, false)
      status('已预约专辑接缝')
      pair.tail = undefined
      pair.next = undefined
    } catch {
      reset()
      status('音频时钟预约失败')
    }
  }

  return {
    update,
    cancelNext,
    reset,
    lookahead,
    diagnostics() {
      return { sampleRate: context?.sampleRate ?? null, cue: mix?.plan ?? null }
    },
    fallbackReason() {
      if (pair?.loading) {
        observePreparation(pair)
        return '交接前未完成读取或解码'
      }
      return state.startsWith('准备完成') ? '未能及时预约' : state
    },
    mixing: () => !!mix,
    armed: (element: HTMLAudioElement) => !!pair?.intro && pair.from.element === element,
    owns: (element: HTMLAudioElement) => current?.track.element === element,
    duration(element: HTMLAudioElement) {
      return current?.track.element === element
        ? current.origin + (current.end - current.start)
        : null
    },
    position(element: HTMLAudioElement) {
      if (!current || current.track.element !== element) return null
      return (
        current.origin +
        Math.max(0, Math.min(current.end, current.track.output.context.currentTime) - current.start)
      )
    },
    commit(from: HTMLAudioElement, to: HTMLAudioElement, fromUrl: string, toUrl: string) {
      if (
        !pair?.intro ||
        pair.from.element !== from ||
        pair.to.element !== to ||
        pair.from.url !== fromUrl ||
        pair.to.url !== toUrl
      )
        return false
      if (mix) mix.committed = true
      else {
        from.pause()
        if (current) stop(current)
      }
      current = pair.intro
      pair = null
      status('')
      return true
    },
    setVolume(value: number) {
      volume = value
      for (const voice of voices)
        voice.level.gain.value = volume * (events.sourceGain?.(voice.track.url) ?? 1)
    },
  }
}
