import type { BeatTimeline } from '../analysis/beat-timeline'
import { continuousBeatCoverage } from '../analysis/beat-scheduling'

export interface MixSilence {
  leading: number
  trailing: number
  /** Quiet music before the trimmed end, eligible for overlap but never skipped. */
  fadeTail?: number
  /** Power inwards from each trim point. Older cached windows are 100 ms. */
  edgePower?: { head: number[]; tail: number[]; step?: 0.05 }
}

export interface MixAnalysis {
  revision?: number
  timeline: BeatTimeline | null
  silence?: MixSilence
}

const CUE_TOLERANCE_SECONDS = 0.045

export interface MixTransition {
  startAt: number
  offset: number
  seconds: number
}

export interface ActiveMix {
  outgoing: string
  incoming: string
  /** Fraction of the outgoing timeline filled when the handoff starts. */
  outgoingPosition: number
  outgoingGain: number
  incomingGain: number
}

export const MAX_MIX_TAIL_SECONDS = 12
const MAX_OVERLAP_SECONDS = 5
export const MIX_LOOKAHEAD_SECONDS = MAX_MIX_TAIL_SECONDS + MAX_OVERLAP_SECONDS + 1

function measureEdgePower(
  channels: readonly Float32Array[],
  rate: number,
  boundary: number,
  fromEnd: boolean,
  count: number,
  stereoMean = false,
): number[] {
  const block = Math.max(1, Math.round(rate * (stereoMean ? 0.05 : 0.1)))
  const levels: number[] = []
  for (let i = 0; i < count; i++) {
    const start = boundary + (fromEnd ? -i - 1 : i) * block
    if (start < 0 || start + block > channels[0]!.length) break
    let power = 0
    for (const channel of channels) {
      let sum = 0
      for (let j = start; j < start + block; j++) sum += channel[j]! ** 2
      power = stereoMean ? power + sum / (block * channels.length) : Math.max(power, sum / block)
    }
    levels.push(power)
  }
  return levels
}

function measureFadeTail(levels: number[]): number {
  if (levels.length < 10) return 0
  const ordered = [...levels].sort((a, b) => a - b)
  // Require both an absolute quiet floor (-32 dBFS RMS) and a 12 dB drop
  // relative to the same outro. Quietly mastered, steady music stays intact.
  const threshold = Math.min(0.025 ** 2, ordered[Math.floor(ordered.length * 0.8)]! / 16)
  const firstAudible = levels.findIndex((power) => power >= threshold)
  return firstAudible >= 8 ? Math.min(MAX_OVERLAP_SECONDS, firstAudible / 10) : 0
}

export function measureMixSilence(
  channels: readonly Float32Array[],
  sampleRate: number,
): MixSilence {
  const length = channels[0]?.length ?? 0
  if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) return { leading: 0, trailing: 0 }
  let head = Math.min(Math.floor(sampleRate * 3), Math.floor(length / 5))
  let tail = Math.min(Math.floor(sampleRate * MAX_MIX_TAIL_SECONDS), Math.floor(length / 2))
  const window = Math.max(1, Math.round(sampleRate * 0.02))
  for (const channel of channels) {
    let i = 0
    while (i < head && Math.abs(channel[i]!) < 0.0001) i++
    head = i
    // Estimate only noise-like energy at the very end. A sustained quiet note must
    // not raise its own silence threshold. Check each channel before accepting a cut.
    const endWindow = Math.min(window, length)
    let energy = 0
    const lag = Math.max(1, Math.round(sampleRate * 0.001))
    let correlation = 0
    let secondCorrelation = 0
    for (let j = length - endWindow; j < length; j++) {
      const sample = channel[j]!
      energy += sample * sample
      // Neighbouring samples in resampled noise are correlated. Compare at 1 and
      // 2 ms instead, so an interpolated codec noise floor still looks like noise.
      correlation += sample * (channel[j - lag] ?? 0)
      secondCorrelation += sample * (channel[j - 2 * lag] ?? 0)
    }
    const noise =
      Math.max(Math.abs(correlation), Math.abs(secondCorrelation)) < energy * 0.4
        ? Math.sqrt(energy / endWindow)
        : 0
    const threshold = Math.max(0.00015, Math.min(0.0007, noise * 1.6))
    let quiet = 0
    while (quiet < tail) {
      const size = Math.min(window, tail - quiet)
      let sum = 0
      let peak = 0
      for (let j = length - quiet - size; j < length - quiet; j++) {
        const sample = channel[j]!
        sum += sample * sample
        peak = Math.max(peak, Math.abs(sample))
      }
      if (sum > size * threshold ** 2 || peak > Math.max(0.002, threshold * 5)) break
      quiet += size
    }
    tail = quiet
  }
  const trailing = tail / sampleRate >= 0.16 ? tail / sampleRate - 0.05 : 0
  const leading = Math.max(0, head / sampleRate - 0.05)
  const tailPower = measureEdgePower(
    channels,
    sampleRate,
    length - Math.round(trailing * sampleRate),
    true,
    120,
  )
  return {
    leading,
    trailing,
    fadeTail: measureFadeTail(tailPower),
    edgePower: {
      step: 0.05,
      head: measureEdgePower(
        channels,
        sampleRate,
        Math.round(leading * sampleRate),
        false,
        140,
        true,
      ),
      tail: measureEdgePower(
        channels,
        sampleRate,
        length - Math.round(trailing * sampleRate),
        true,
        140,
        true,
      ),
    },
  }
}

// Require a recurring accent over multiple cycles. A single crash or the
// first detected beat is insufficient evidence for the position in a bar.
function recurringAccent(beats: number[], period: number, levels: Float32Array, step: number) {
  if (beats.length < 6 || !period) return null
  const origin = beats[0]!
  for (const cycle of [4, 3]) {
    const groups = Array.from({ length: cycle }, () => [] as number[])
    for (const time of beats) {
      const index = Math.round((time - origin) / period) % cycle
      groups[index]!.push(levels[Math.round(time / step)]!)
    }
    if (groups.some((group) => group.length < 2)) continue
    // Even the weaker repetitions should stand out. Do not lock to an accent
    // when the other phases are comparably strong or the evidence is sparse.
    const means = groups.map((group) => group.reduce((sum, x) => sum + x, 0) / group.length)
    const phase = means.indexOf(Math.max(...means))
    const runnerUp = Math.max(...means.filter((_, i) => i !== phase))
    if (Math.min(...groups[phase]!) > runnerUp + Math.max(0.08, runnerUp * 0.15)) {
      return { cycle, time: origin + phase * period }
    }
  }
  return null
}

// 在八秒窗口里，以两端的实测强峰为锚点尝试不同拍数。
// 同时要求大多数强峰落在网格上、网格上大多数拍都有实测支持，避免把漏拍误判为倍速。
function fitBeatGrid(peaks: number[], levels: Float32Array, step: number) {
  const strengths = peaks.map((frame) => levels[frame]!).sort((a, b) => a - b)
  const threshold = (strengths[Math.floor(strengths.length * 0.75)] ?? 0) * 0.55
  const times = peaks.filter((frame) => levels[frame]! >= threshold).map((frame) => frame * step)
  let bestScore = 0
  let grid = { period: 0, beats: [] as number[] }
  if (times.length < 5) return grid

  for (const first of times.slice(0, 3)) {
    for (const last of times.slice(-3)) {
      const span = last - first
      for (
        let count = Math.max(4, Math.ceil(span / 1.01));
        count <= Math.floor(span / 0.295);
        count++
      ) {
        const period = span / count
        const tolerance = Math.min(period * 0.15, Math.max(0.035, step * 1.5))
        const matches: number[] = []
        let score = 0
        for (const time of times) {
          const delta = time - first
          const error = Math.abs(delta - Math.round(delta / period) * period)
          if (error > tolerance) continue
          matches.push(time)
          score += 1 - 0.5 * (error / tolerance) ** 2
        }
        if (matches.length < 5 || matches.length < times.length * 0.7) continue
        const slots = 1 + Math.round((matches.at(-1)! - matches[0]!) / period)
        const coverage = matches.length / slots
        score *= coverage
        if (coverage >= 0.65 && score > bestScore) {
          bestScore = score
          grid = { period, beats: matches }
        }
      }
    }
  }
  return grid
}

// 只读连续分析过的区间。窗口中未构建的零值没有音量或节奏含义。
function readEdge(timeline: BeatTimeline | null, start: number, end: number) {
  if (!timeline || end - start < 1 || timeline.stepSeconds <= 0) return null
  // Native media duration can include AAC padding already removed by the PCM
  // decoder. Bound the analysis window, keeping transport times in media seconds.
  if (end > timeline.durationSeconds && end - timeline.durationSeconds <= 0.25)
    end = timeline.durationSeconds
  const ranges = timeline.completedRanges ?? [
    { startSeconds: 0, endSeconds: timeline.builtUntilSeconds ?? timeline.durationSeconds },
  ]
  if (continuousBeatCoverage(ranges, start, timeline.durationSeconds) + 0.03 < end - start)
    return null
  const step = timeline.stepSeconds
  const levels = timeline.levels[1]
  const first = Math.ceil(start / step)
  const last = Math.min(Math.floor(end / step), levels.length - 1, timeline.sustain.length - 1)
  if (first >= last) return null
  let energy = 0
  const peaks: number[] = []
  for (let i = first; i <= last; i++) {
    energy += timeline.sustain[i]!
    const level = levels[i]!
    if (level < 0.12 || level <= (levels[i - 1] ?? 0) || level < (levels[i + 1] ?? 0)) continue
    const previous = peaks.at(-1)
    if (previous === undefined || (i - previous) * step >= 0.18) peaks.push(i)
    else if (level > levels[previous]!) peaks[peaks.length - 1] = i
  }
  const grid = fitBeatGrid(peaks, levels, step)
  const strongest = peaks.reduce((value, index) => Math.max(value, levels[index]!), 0)
  const attack = peaks.find((index) => levels[index]! >= Math.max(0.18, strongest * 0.6))
  return {
    attack: attack === undefined ? null : attack * step,
    energy: energy / (last - first + 1),
    ...grid,
    accent: recurringAccent(grid.beats, grid.period, levels, step),
  }
}

// Compare the same portion of each recording for every candidate. Include both
// sides of the overlap: a quiet passage can start before or persist after it.
function quietRun(
  tail: number[],
  head: number[],
  seconds: number,
  tailStep: number,
  headStep: number,
  padding: number,
): number {
  const step = Math.min(tailStep, headStep)
  const start = 7 - seconds
  const floors = [0.013 ** 2, 0.016 ** 2, 0.02 ** 2]
  const runs = [0, 0, 0]
  const longest = [0, 0, 0]
  for (let frame = 0; (frame + 0.5) * step < start + 7; frame++) {
    const time = (frame + 0.5) * step
    const gains = equalPowerGains((time - start) / seconds)
    const power =
      (tail[Math.floor((7 - time - padding) / tailStep)] ?? 0) * gains.outgoing ** 2 +
      (head[Math.floor((time - start) / headStep)] ?? 0) * gains.incoming ** 2
    for (let j = 0; j < floors.length; j++) {
      runs[j] = power < floors[j]! ? runs[j]! + 1 : 0
      longest[j] = Math.max(longest[j]!, runs[j]!)
    }
  }
  return ((longest[0]! + 6 * longest[1]! + longest[2]!) * step) / 8
}

/** 选曲尾衔接点，让新歌的第一拍尽量落在旧歌实测的拍点上，不改变原速。 */
export function planSmartMix(
  duration: number,
  nextDuration: number,
  outgoing: MixAnalysis,
  incoming: MixAnalysis,
  currentTime = 0,
): MixTransition | null {
  if (![duration, nextDuration].every((value) => Number.isFinite(value) && value >= 3)) return null
  const end =
    duration - Math.min(outgoing.silence?.trailing ?? 0, MAX_MIX_TAIL_SECONDS, duration / 2)
  const offset = Math.min(incoming.silence?.leading ?? 0, nextDuration / 5)
  const tail = readEdge(outgoing.timeline, Math.max(0, end - 8), end)
  const head = readEdge(incoming.timeline, offset, Math.min(nextDuration, offset + 8))
  const limit = Math.min(MAX_OVERLAP_SECONDS, end / 4, (nextDuration - offset) / 4)
  const fadeTail = Math.min(limit, outgoing.silence?.fadeTail ?? 0)
  const tailPower = outgoing.silence?.edgePower?.tail
  const headPower = incoming.silence?.edgePower?.head
  const tailStep = outgoing.silence?.edgePower?.step ?? 0.1
  const headStep = incoming.silence?.edgePower?.step ?? 0.1
  const durationDifference = duration - (outgoing.timeline?.durationSeconds ?? duration)
  const padding = durationDifference > 0 && durationDifference <= 0.25 ? durationDifference : 0
  function choose(candidates: number[], preferred: number, onBeat: boolean) {
    let best = candidates[0]!
    let bestCost = Infinity
    for (const overlap of candidates) {
      let cost = Math.abs(overlap - preferred)
      if (
        tailPower &&
        headPower &&
        tailPower.length * tailStep >= 7 &&
        headPower.length * headStep >= 7
      ) {
        cost = 0.025 * cost + quietRun(tailPower, headPower, overlap, tailStep, headStep, padding)
        if (head?.attack != null) {
          const attack = Math.max(0.05, head.attack - offset)
          if (attack < overlap) {
            const gains = equalPowerGains(attack / overlap)
            const signal = (headPower[Math.floor(attack / headStep)] ?? 0) * gains.incoming ** 2
            const mask =
              (tailPower[Math.floor((overlap - attack - padding) / tailStep)] ?? 0) *
              gains.outgoing ** 2
            // Penalize an inaudible attack only when the other track has energy
            // to mask it. Silence and a sparse piano pickup need no drum penalty.
            cost += (0.16 * mask) / (mask + signal + 0.016 ** 2)
          }
        }
        if (onBeat && tail && head && tail.period) {
          for (const beat of head.beats.slice(0, 3)) {
            if (beat - offset >= overlap) break
            const time = end - overlap + beat - offset
            const error = Math.min(...tail.beats.map((t) => Math.abs(time - t)))
            cost += 0.12 * Math.min(1, error / tail.period)
          }
        }
      }
      if (cost < bestCost) {
        best = overlap
        bestCost = cost
      }
    }
    return best
  }
  let seconds = Math.min(limit, Math.max(fadeTail, 1.25))
  if (tail && head) {
    const busy = Math.max(tail.energy, head.energy)
    seconds = Math.min(limit, Math.max(fadeTail, busy > 0.45 ? 1.5 : 3))
    if (tail.period && head.period) {
      // 两首歌在重叠期里漂移超过约 1/8 拍时，缩短叠拍，避免鼓点打架。
      const drift = Math.abs(tail.period - head.period)
      const maxSeconds = drift > 0 ? (tail.period * head.period) / (8 * drift) : Infinity
      const overlapLimit = Math.min(limit, maxSeconds)
      if (overlapLimit >= 2 * head.period) {
        const firstBeat = head.beats[0]! - offset
        const secondBeat = head.beats[1]! - offset
        const preferred =
          end - Math.min(overlapLimit, Math.max(fadeTail, (busy > 0.45 ? 4 : 8) * tail.period))
        const candidates = tail.beats
          .map((beat) => beat - firstBeat)
          .filter(
            (time) =>
              time >= Math.max(end - overlapLimit, currentTime - CUE_TOLERANCE_SECONDS) &&
              time <= end - Math.max(0.65, secondBeat) &&
              tail.beats.some((beat) => Math.abs(beat - (time + secondBeat)) <= tail.period / 8),
          )
        if (candidates.length) {
          // Match the recurring accent phase, including pickups before the first
          // accent. Keep the existing beat-only choice on ambiguous material.
          const tailAccent = tail.accent
          const headAccent = head.accent
          let aligned = candidates
          if (tailAccent && headAccent && tailAccent.cycle === headAccent.cycle) {
            const headPhase = Math.round((head.beats[0]! - headAccent.time) / head.period)
            const samePhase = candidates.filter((start) => {
              const tailPhase = Math.round((start + firstBeat - tailAccent.time) / tail.period)
              return (tailPhase - headPhase) % tailAccent.cycle === 0
            })
            if (samePhase.length) aligned = samePhase
          }
          const selected = choose(
            aligned.map((start) => end - start),
            end - preferred,
            true,
          )
          return { startAt: end - selected, seconds: selected, offset }
        }
      }
      seconds = Math.min(seconds, Math.max(1, fadeTail))
    }
  }
  const candidates = [seconds, ...[3, 2.25, 1.5, 1.25].filter((value) => value < seconds)]
  seconds = choose(candidates, seconds, false)
  return { startAt: end - seconds, seconds, offset }
}

export function equalPowerGains(progress: number): { incoming: number; outgoing: number } {
  const t = Math.min(1, Math.max(0, progress))
  return {
    incoming: Math.sin((t * Math.PI) / 2),
    outgoing: t === 1 ? 0 : Math.cos((t * Math.PI) / 2),
  }
}

/** Cache just the current pair. A passed beat or a backwards seek changes the
 * candidates available to the planner, even for identical analysis data. */
export function createMixPlanner(plan = planSmartMix) {
  interface Input {
    source: string
    duration: number
    analysis: MixAnalysis
  }
  let cached: { from: Input; to: Input; position: number; cue: MixTransition | null } | null = null
  function unchanged(a: Input, b: Input) {
    return (
      a.source === b.source &&
      a.duration === b.duration &&
      a.analysis.timeline === b.analysis.timeline &&
      a.analysis.revision === b.analysis.revision &&
      a.analysis.silence === b.analysis.silence
    )
  }
  return {
    reset() {
      cached = null
    },
    select(from: Input, to: Input, position: number): MixTransition | null {
      if (
        cached &&
        position >= cached.position &&
        (!cached.cue || position <= cached.cue.startAt + CUE_TOLERANCE_SECONDS) &&
        unchanged(cached.from, from) &&
        unchanged(cached.to, to)
      ) {
        cached.position = position
        return cached.cue
      }
      const cue = plan(from.duration, to.duration, from.analysis, to.analysis, position)
      cached = {
        from: { ...from, analysis: { ...from.analysis } },
        to: { ...to, analysis: { ...to.analysis } },
        position,
        cue,
      }
      return cue
    },
  }
}
