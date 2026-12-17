import type { ActiveMix } from '../audio/smart-mix'

export interface FlowSignal {
  level: number
  sustain: number
  bands: readonly number[]
}

const unit = (x: number): number => Math.min(1, Math.max(0, x))

function follow(current: number, target: number, dt: number, rise: number, fall: number): number {
  const tau = target > current ? rise : fall
  return target + (current - target) * Math.exp(-dt / tau)
}

// 仅在首次载入时错开各曲目的波形起点，连续播放和换歌时保持同一条时间轴。
function initialFlowTime(trackId: string): number {
  if (!trackId) return 0
  let hash = 2166136261
  for (let i = 0; i < trackId.length; i++) hash = Math.imul(hash ^ trackId.charCodeAt(i), 16777619)
  return ((hash >>> 0) % 60000) / 1000
}

/** 积分速度而非缩放绝对时间，调速、暂停和衔接曲目都不会重置流向。 */
export function createFlowMotion(trackId = '') {
  const state = { time: initialFlowTime(trackId), pulse: 0, energy: 0, sheen: 0 }
  let velocity = 0
  function advance(dt: number, speed: number, intensity: number, signal: FlowSignal): void {
    const gain = unit(intensity / 0.65)
    if (gain === 0) {
      state.pulse = state.energy = state.sheen = 0
    } else {
      // 频谱表在静音时也有装饰性波动。只让真实的节拍与延音打开响应。
      const [sub = 0, low = 0, mid = 0, high = 0, air = 0] = signal.bands
      const gate = unit(signal.level * 2 + signal.sustain * 3)
      const bass = gate * (sub * 0.6 + low * 0.4)
      const body = unit(signal.sustain * 0.85 + bass * 0.45 + mid * gate * 0.3)
      const light = gate * (high * 0.6 + air * 0.4)
      // 分析器已经按拍长做过衰减。这里只缓和帧间跳变，避免连续鼓点连成常亮。
      // 低频给已有的重音加力，持续的低音本身只推动底色。
      const accent = unit(signal.level * (1 + 0.25 * bass))
      const pulseGain = gain * (1 + 0.45 * (1 - gain))
      state.pulse = follow(state.pulse, pulseGain * accent, dt, 0.014, 0.068)
      state.energy = follow(state.energy, gain * body, dt, 0.85, 1.65)
      state.sheen = follow(state.sheen, gain * light, dt, 0.055, 0.18)
    }
    velocity = speed * (1 + state.energy * 1.6)
    state.time += dt * velocity
  }
  /** 暂停时缓慢收回光影，避免重拍停在峰值时画面跳变。 */
  function settle(dt: number): boolean {
    const decay = Math.exp(-dt / 0.12)
    velocity *= decay
    state.time += dt * velocity
    state.pulse *= decay
    state.energy *= decay
    state.sheen *= decay
    if (Math.max(velocity, state.pulse, state.energy, state.sheen) > 0.008) return true
    velocity = state.pulse = state.energy = state.sheen = 0
    return false
  }
  return { state, advance, settle }
}

/** 快速连续切换时，以当前混合结果作为下一次过渡起点。无需从 GPU 回读画面。 */
export function blendFlowCovers(from: Uint8Array, to: Uint8Array, amount: number): Uint8Array {
  if (amount >= 1) return to
  if (amount <= 0) return from
  return from.map((value, i) => Math.round(value + (to[i]! - value) * amount))
}

export function coverProgress(
  seconds: number,
  mix: Pick<ActiveMix, 'incomingGain' | 'outgoingGain'> | null,
): number {
  if (mix) {
    const total = mix.incomingGain + mix.outgoingGain
    if (total > 0) return unit(mix.incomingGain / total)
  }
  return 1 - (1 - unit(seconds / 1.25)) ** 3
}
