import { readonly, shallowRef } from 'vue'
import { LIORA_ASSETS, LIORA_VERSION, type LioraAssets } from '../../core/analysis/liora'
import { invalidateBeatModelSessions } from './beat-worker-pool'
import { createLioraAssetStore } from './liora-cache'

export interface LioraModelStatus {
  phase: 'checking' | 'missing' | 'downloading' | 'removing' | 'ready' | 'error'
  progress: number
  error: string | null
}

function supportsSimd(): boolean {
  // Tiny function returning i8x16.splat(0). This feature probe has no network I/O.
  return (
    typeof WebAssembly !== 'undefined' &&
    WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 8, 1, 6, 0, 65, 0, 253,
        15, 11,
      ]),
    )
  )
}

const variant = supportsSimd() ? 'simd' : 'scalar'
const engine = LIORA_ASSETS[variant]
const total = engine.bytes + LIORA_ASSETS.model.bytes
let cache: ReturnType<typeof createLioraAssetStore> | null = null
function store(): ReturnType<typeof createLioraAssetStore> {
  return (cache ??= createLioraAssetStore({
    version: LIORA_VERSION,
    parts: [engine, LIORA_ASSETS.model],
  }))
}

const status = shallowRef<LioraModelStatus>({ phase: 'checking', progress: 0, error: null })
let initialized: Promise<void> | null = null
let removal: Promise<void> | null = null
let pending: { controller: AbortController; done: Promise<boolean> } | null = null
let saved = 0
let revision = 0

// Only the retired optional packs and their shared inference runtime belong to us.
async function retireOldDownloads(): Promise<void> {
  const storage = globalThis.caches
  if (!storage?.keys) return
  const names = (await storage.keys()).filter((key) =>
    /^meliora-beat-this-(?:beat-this-(?:small0|final0)-v\d+|ort-[\d.]+)$/.test(key),
  )
  await Promise.allSettled(names.map((key) => storage.delete(key)))
}

function initialize(): Promise<void> {
  if (initialized) return initialized
  void retireOldDownloads().catch(() => {})
  initialized = (async () => {
    const ready = await store().has()
    saved = ready ? 1 : (await store().savedBytes()) / total
    status.value = { phase: ready ? 'ready' : 'missing', progress: saved, error: null }
  })().catch(() => {
    status.value = { phase: 'missing', progress: 0, error: null }
  })
  return initialized
}

function cancel(): void {
  if (!pending || status.value.phase !== 'downloading') return
  pending.controller.abort()
  status.value = { phase: 'missing', progress: saved, error: null }
}

function finishDownload(controller: AbortController): void {
  if (pending?.controller === controller) pending = null
}

async function download(): Promise<boolean> {
  await initialize()
  while (pending || removal) {
    if (removal) await removal
    else if (pending && !pending.controller.signal.aborted) return pending.done
    else await pending?.done
  }
  if (status.value.phase === 'ready') return true
  if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') {
    status.value = {
      phase: 'error',
      progress: saved,
      error: '当前浏览器不支持 Liora，请使用基础模式',
    }
    return false
  }
  const current = ++revision
  const controller = new AbortController()
  const { signal } = controller
  status.value = { phase: 'downloading', progress: saved, error: null }
  const done = (async (): Promise<boolean> => {
    try {
      await store().download(signal, (received, verified) => {
        if (revision !== current) return
        saved = verified / total
        if (!signal.aborted)
          status.value = { phase: 'downloading', progress: received / total, error: null }
      })
      signal.throwIfAborted()
      if (revision !== current) return false
      saved = 1
      status.value = { phase: 'ready', progress: 1, error: null }
      return true
    } catch (error) {
      if (revision === current) {
        status.value = signal.aborted
          ? { phase: 'missing', progress: saved, error: null }
          : {
              phase: 'error',
              progress: saved,
              error:
                error instanceof Error && /[\u3400-\u9fff]/.test(error.message)
                  ? error.message
                  : '下载失败，请检查网络后重试',
            }
      }
      return false
    } finally {
      finishDownload(controller)
    }
  })()
  pending = { controller, done }
  return done
}

async function remove(): Promise<void> {
  await initialize()
  if (removal) return removal
  ++revision
  const previous = pending
  previous?.controller.abort()
  status.value = { phase: 'removing', progress: 0, error: null }
  invalidateBeatModelSessions()
  removal = (async () => {
    try {
      await previous?.done
      await store().clear()
      saved = 0
      status.value = { phase: 'missing', progress: 0, error: null }
    } catch {
      status.value = { phase: 'error', progress: saved, error: '模型缓存未能删除，请重试' }
    } finally {
      removal = null
    }
  })()
  return removal
}

/** Playback can only open a verified local download. It never calls download(). */
export async function readLioraModel(signal: AbortSignal): Promise<LioraAssets> {
  await initialize()
  signal.throwIfAborted()
  if (status.value.phase !== 'ready') throw new Error('请先在设置中下载并启用 Liora')
  const current = revision
  try {
    const parts = await store().read(signal)
    signal.throwIfAborted()
    if (revision !== current || !parts?.[0] || !parts[1])
      throw new Error('模型缓存已被清理，请重新下载')
    return { wasmBinary: parts[0], model: parts[1] }
  } catch (error) {
    if (!signal.aborted && current === revision) {
      saved = 0
      status.value = { phase: 'error', progress: 0, error: '模型缓存无法读取，请重新下载' }
    }
    throw error
  }
}

export function useLioraModel() {
  return {
    status: readonly(status),
    initialize,
    download,
    cancel,
    remove,
    savedBytes: () => store().savedBytes(),
    downloadBytes: total,
  }
}
