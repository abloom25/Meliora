import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

const cache = vi.hoisted(() => ({
  has: vi.fn<() => Promise<boolean>>(),
  savedBytes: vi.fn<() => Promise<number>>(),
  read: vi.fn<(signal: AbortSignal) => Promise<ArrayBuffer[] | null>>(),
  download:
    vi.fn<
      (signal: AbortSignal, progress: (bytes: number, saved: number) => void) => Promise<void>
    >(),
  clear: vi.fn<() => Promise<void>>(),
}))
const invalidate = vi.hoisted(() => vi.fn())
vi.mock('../platform/web/liora-cache', () => ({ createLioraAssetStore: () => cache }))
vi.mock('../platform/web/beat-worker-pool', () => ({ invalidateBeatModelSessions: invalidate }))
async function local() {
  const { useLioraModel, readLioraModel } = await import('../platform/web/useLioraModel')
  return { ...useLioraModel(), readLioraModel }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  cache.has.mockResolvedValue(false)
  cache.savedBytes.mockResolvedValue(0)
  cache.read.mockResolvedValue([new ArrayBuffer(12), new ArrayBuffer(20)])
  cache.download.mockResolvedValue(undefined)
  cache.clear.mockResolvedValue(undefined)
  vi.stubGlobal('Worker', class {})
})
afterEach(() => vi.unstubAllGlobals())
describe('manual Liora installation', () => {
  it('checks locally, retires only known downloads and never downloads on playback', async () => {
    const retired = [
      'meliora-beat-this-beat-this-small0-v1',
      'meliora-beat-this-beat-this-final0-v1',
      'meliora-beat-this-ort-1.30.0',
    ]
    const storage = {
      keys: vi.fn(async () => [
        ...retired,
        'meliora-liora-0.1.0',
        'other',
        'meliora-beat-this-license',
        'meliora-shell-1',
      ]),
      delete: vi.fn(async () => true),
    }
    vi.stubGlobal('caches', storage)
    const m = await local()
    await Promise.all([m.initialize(), m.initialize()])
    expect(cache.has).toHaveBeenCalledOnce()
    expect(m.status.value.phase).toBe('missing')
    await expect(m.readLioraModel(new AbortController().signal)).rejects.toThrow('下载')
    expect(storage.delete.mock.calls).toEqual(retired.map((k) => [k]))
    expect(cache.read).not.toHaveBeenCalled()
    expect(cache.download).not.toHaveBeenCalled()
  })

  it('shares one explicit download and stops at the last verified byte count when cancelled', async () => {
    const m = await local()
    cache.download.mockImplementationOnce(
      (signal, report) =>
        new Promise((_, reject) => {
          report(0.75 * m.downloadBytes, 0.25 * m.downloadBytes)
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    )
    const first = m.download(),
      second = m.download()
    await flushPromises()
    expect(m.status.value).toMatchObject({ phase: 'downloading', progress: 0.75 })
    expect(cache.download).toHaveBeenCalledOnce()
    m.cancel()
    expect(m.status.value).toMatchObject({ phase: 'missing', progress: 0.25 })
    const third = m.download()
    expect(await Promise.all([first, second, third])).toEqual([false, false, true])
    expect(cache.download).toHaveBeenCalledTimes(2)
    expect(m.status.value.phase).toBe('ready')
    const model = await m.readLioraModel(new AbortController().signal)
    expect(model.model.byteLength).toBe(20)
    expect(model.wasmBinary.byteLength).toBe(12)
  })

  it('waits for pending writes, invalidates the worker and cannot restore a deleted model', async () => {
    const m = await local()
    let finish!: () => void
    cache.download.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const writing = m.download()
    await flushPromises()
    const removing = m.remove()
    await flushPromises()
    expect(m.status.value.phase).toBe('removing')
    expect(invalidate).toHaveBeenCalledOnce()
    expect(cache.download.mock.calls[0]![0].aborted).toBe(true)
    expect(cache.clear).not.toHaveBeenCalled()
    finish()
    expect(await writing).toBe(false)
    await removing
    expect(cache.clear).toHaveBeenCalledOnce()
    expect(m.status.value.phase).toBe('missing')
  })

  it('requires an explicit retry after a missing or corrupted local part', async () => {
    cache.has.mockResolvedValue(true)
    cache.read.mockResolvedValue(null)
    const m = await local()
    await expect(m.readLioraModel(new AbortController().signal)).rejects.toThrow('重新下载')
    expect(m.status.value.phase).toBe('error')
    expect(cache.download).not.toHaveBeenCalled()
    await m.download()
    expect(m.status.value.phase).toBe('ready')
  })

  it('invalidates an in-progress cache read when the model is removed', async () => {
    cache.has.mockResolvedValue(true)
    let finish!: (value: ArrayBuffer[]) => void
    cache.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const m = await local()
    const check = expect(m.readLioraModel(new AbortController().signal)).rejects.toThrow('重新下载')
    await flushPromises()
    await m.remove()
    finish([new ArrayBuffer(4), new ArrayBuffer(4)])
    await check
    expect(m.status.value.phase).toBe('missing')
  })
  it('does not spend bandwidth when workers are unavailable', async () => {
    vi.stubGlobal('Worker', undefined)
    const m = await local()
    expect(await m.download()).toBe(false)
    expect(m.status.value.error).toContain('基础模式')
    expect(cache.download).not.toHaveBeenCalled()
  })
})
