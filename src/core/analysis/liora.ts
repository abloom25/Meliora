// Liora 0.1 stores these native curves alongside one blended column in the
// four-channel WASM output and cached timelines. Only native curves are selectable.
export const LIORA_STYLES = {
  gentle: { label: '轻柔', column: 0 },
  brightness: { label: '律动', column: 1 },
  pulse: { label: '跟拍', column: 3 },
} as const
export type LioraStyle = keyof typeof LIORA_STYLES
export const DEFAULT_LIORA_STYLE: LioraStyle = 'brightness'

export function sanitizeLioraStyle(value: unknown): LioraStyle {
  return value === 'gentle' || value === 'pulse' ? value : DEFAULT_LIORA_STYLE
}

export const LIORA_VERSION = 'liora-0.1.0'
export const LIORA_RATE = 44100
export const LIORA_BLOCK = 16384
export const LIORA_DELAY_FRAMES = 435422
export const LIORA_ASSETS = {
  model: {
    url: '/models/liora/vocals-0.1.0.bin',
    bytes: 10038732,
    sha256: 'e9294ba0356dc739b2c1034fa4fedb3318027257da986ba25c93e619c4918013',
  },
  simd: {
    url: '/models/liora/engine-0.1.0-simd.wasm',
    bytes: 61427,
    sha256: '9b30bcf9daf6d4c82c909d920ed9c8ebd832ada94acf03992a08199f3b09a07e',
  },
  scalar: {
    url: '/models/liora/engine-0.1.0-scalar.wasm',
    bytes: 56957,
    sha256: 'b58f98a2a86284ee26200233f12826d9b66dbab870331c6bc179ec9ec0a2664b',
  },
} as const

export interface LioraAssets {
  model: ArrayBuffer
  wasmBinary: ArrayBuffer
}

export interface LioraAssetPart {
  url: string
  bytes: number
  sha256: string
}
