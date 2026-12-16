/// <reference types="node" />
import { createHash, randomFillSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  LIORA_ASSETS,
  LIORA_DELAY_FRAMES,
  LIORA_BLOCK,
  LIORA_RATE,
  LIORA_STYLES,
  type LioraAssetPart,
} from '../core/analysis/liora'

function asset(part: LioraAssetPart) {
  const bytes = readFileSync('public' + part.url)
  expect(bytes.byteLength).toBe(part.bytes)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(part.sha256)
  return new Uint8Array(bytes)
}
interface Native {
  _initialize(): void
  memory: WebAssembly.Memory
  open(): number
  reset(): void
  process(count: number): number
  model(): number
  input(): number
  output(): number
}

function load(variant: 'simd' | 'scalar') {
  const code = new WebAssembly.Module(asset(LIORA_ASSETS[variant]))
  expect(WebAssembly.Module.imports(code).map((i) => i.name)).toEqual(['random_get'])
  const wasm = new WebAssembly.Instance(code, {
    wasi_snapshot_preview1: {
      random_get(at: number, n: number): number {
        randomFillSync(new Uint8Array(wasm.memory.buffer, at, n))
        return 0
      },
    },
  }).exports as unknown as Native
  wasm._initialize()
  new Uint8Array(wasm.memory.buffer, wasm.model(), LIORA_ASSETS.model.bytes).set(
    asset(LIORA_ASSETS.model),
  )
  expect(wasm.open()).toBe(LIORA_DELAY_FRAMES)
  return wasm
}

function process(wasm: Native, seconds: number, chunk: number, tones: boolean) {
  wasm.reset()
  const frames = LIORA_RATE * seconds
  const input = new Float32Array(wasm.memory.buffer, wasm.input(), LIORA_BLOCK * 2)
  const result: number[] = []
  function collect(count: number) {
    if (count < 0) throw new Error('Liora rejected the block')
    const rows = new Float32Array(wasm.memory.buffer, wasm.output(), count * 4)
    for (const v of rows) result.push(v)
  }
  for (let at = 0; at < frames; at += chunk) {
    const n = Math.min(frames - at, chunk)
    for (let i = 0; i < n; i++) {
      const t = (i + at) / LIORA_RATE
      const phase = t % 0.47
      const v =
        tones && t > 0.3 && t < 4
          ? (Math.sin(phase * 620) * 0.7 + Math.sin(phase * 1732) * 0.12) * Math.exp(-phase * 26)
          : 0
      input[i * 2] = v
      input[i * 2 + 1] = -v * 0.15
    }
    collect(wasm.process(n))
  }
  collect(wasm.process(0))
  return result
}

describe('published Liora engine and model', () => {
  it('validates hashes, produces three distinct native curves and resets before a silent song', () => {
    const wasm = load('simd')
    const memory = wasm.memory.buffer.byteLength
    expect(memory).toBeLessThanOrEqual(32 * 1024 * 1024)
    expect(wasm.process(LIORA_BLOCK + 1)).toBe(-1)
    const rows = process(wasm, 5, LIORA_BLOCK, true)
    expect(rows).toHaveLength(5 * 60 * 4)
    expect(rows.every((v) => v >= 0 && v <= 1)).toBe(true)
    expect(Math.max(...rows)).toBeGreaterThan(0.1)
    const curves = Object.values(LIORA_STYLES).map(({ column }) =>
      rows.filter((_, i) => i % 4 === column),
    )
    expect(curves).toHaveLength(3)
    for (const [i, curve] of curves.entries()) {
      expect(Math.max(...curve)).toBeGreaterThan(0)
      for (const other of curves.slice(0, i)) expect(curve).not.toEqual(other)
    }
    const irregular = process(wasm, 5, 1365, true)
    expect(irregular.every((v, i) => v === rows[i])).toBe(true)
    const silent = process(wasm, 2, 1234, false)
    expect(silent).toHaveLength(2 * 60 * 4)
    expect(silent.every((v) => v === 0)).toBe(true)
    expect(wasm.memory.buffer.byteLength).toBe(memory)
  }, 20000)

  it('keeps the scalar fallback on the same clock, including EOF flushing', () => {
    const simd = process(load('simd'), 3, 1024, true)
    const scalar = process(load('scalar'), 3, 8191, true)
    expect(scalar).toHaveLength(simd.length)
    expect(scalar.every((v, i) => Math.abs(v - simd[i]!) < 1e-5)).toBe(true)
  }, 20000)
})
