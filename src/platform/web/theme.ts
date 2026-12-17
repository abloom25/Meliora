import { LruCache } from '../../core/util/lru-cache'
import {
  extractThemeVariantsFromPixels,
  THEME_SAMPLE_SIZE as SAMPLE_SIZE,
  type ThemeVariants,
} from '../../core/theme/palette'
import type { ThemeResponse } from '../../workers/theme-extractor.worker'

export type { ThemeVariants } from '../../core/theme/palette'
export { createThemeVariants } from '../../core/theme/palette'

const themeCache = new LruCache<string, ThemeVariants | null>(64)
const themeInFlight = new Map<string, Promise<ThemeVariants | null>>()
const WORKER_TIMEOUT_MS = 1500
// 图片既不 onload 也不 onerror(挂起)时的兜底,按失败路径处理
const IMAGE_LOAD_TIMEOUT_MS = 4000

// ===== Worker 单例（懒加载） =====
let workerInstance: Worker | null = null
let workerCreationFailed = false
let nextRequestId = 0
const pendingRequests = new Map<
  number,
  { resolve: (theme: ThemeResponse['theme']) => void; timer: number }
>()

function supportsWorker(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap !== 'undefined'
  )
}

function getWorker(): Worker | null {
  if (workerCreationFailed) return null
  if (workerInstance) return workerInstance
  if (!supportsWorker()) return null
  try {
    workerInstance = new Worker(
      new URL('../../workers/theme-extractor.worker.ts', import.meta.url),
      {
        type: 'module',
      },
    )
    workerInstance.onmessage = (event: MessageEvent<ThemeResponse>) => {
      const { id, theme } = event.data
      const pending = pendingRequests.get(id)
      if (!pending) return
      window.clearTimeout(pending.timer)
      pendingRequests.delete(id)
      pending.resolve(theme)
    }
    workerInstance.onerror = workerInstance.onmessageerror = () => {
      // 仅未能完成计算的请求需要在主线程重新采样。
      for (const [, pending] of pendingRequests) {
        window.clearTimeout(pending.timer)
        pending.resolve(undefined)
      }
      pendingRequests.clear()
      workerInstance?.terminate()
      workerInstance = null
      workerCreationFailed = true
    }
    return workerInstance
  } catch {
    workerCreationFailed = true
    return null
  }
}

async function extractViaWorker(image: HTMLImageElement): Promise<ThemeResponse['theme']> {
  const worker = getWorker()
  if (!worker) return undefined
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(image, {
      resizeWidth: SAMPLE_SIZE,
      resizeHeight: SAMPLE_SIZE,
      resizeQuality: 'medium',
    })
  } catch {
    return undefined
  }
  const id = ++nextRequestId
  return new Promise<ThemeResponse['theme']>((resolve) => {
    // 1.5s 超时兜底：Worker 卡住时回退到主线程
    const timer = window.setTimeout(() => {
      if (!pendingRequests.has(id)) return
      pendingRequests.delete(id)
      resolve(undefined)
    }, WORKER_TIMEOUT_MS)
    pendingRequests.set(id, { resolve, timer })
    try {
      worker.postMessage({ id, imageBitmap: bitmap }, [bitmap])
    } catch {
      window.clearTimeout(timer)
      pendingRequests.delete(id)
      bitmap.close?.()
      resolve(undefined)
    }
  })
}

function extractOnMainThread(image: HTMLImageElement): ThemeResponse['theme'] {
  const canvas = document.createElement('canvas')
  canvas.width = SAMPLE_SIZE
  canvas.height = SAMPLE_SIZE
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return undefined
    context.imageSmoothingQuality = 'medium'
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
    const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data
    return extractThemeVariantsFromPixels(pixels, SAMPLE_SIZE, SAMPLE_SIZE)
  } catch {
    return undefined
  }
}

/**
 * 从 <img> 元素提取主题色。
 * - 支持 Worker 的浏览器：通过 Worker 处理（主线程仅 createImageBitmap + postMessage）
 * - 不支持时：主线程同步采样（与改造前行为一致）
 *
 * 返回 Promise 是因为新增了异步路径；上层 await 即可。
 */
export async function extractThemeVariants(image: HTMLImageElement): Promise<ThemeVariants | null> {
  const cacheKey = image.currentSrc || image.src
  if (cacheKey) {
    const cached = themeCache.get(cacheKey)
    if (cached !== undefined) return cached
    const pending = themeInFlight.get(cacheKey)
    if (pending) return pending
  }

  const pending = (async () => {
    const result = await extractViaWorker(image)
    // 异步处理期间可复用同一个 img，不能把新图的主线程采样缓存到旧地址。
    if (result === undefined && (image.currentSrc || image.src) !== cacheKey) return null
    const theme = result === undefined ? extractOnMainThread(image) : result
    // 读图失败不写入缓存，下一次加载同 URL 时仍可重试。
    if (cacheKey && theme !== undefined) themeCache.set(cacheKey, theme)
    return theme ?? null
  })()

  if (!cacheKey) return pending

  themeInFlight.set(cacheKey, pending)
  try {
    return await pending
  } finally {
    themeInFlight.delete(cacheKey)
  }
}

export function loadThemeVariants(url: string): Promise<ThemeVariants | null> {
  if (themeCache.has(url)) return Promise.resolve(themeCache.get(url) ?? null)
  return new Promise((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    let settled = false
    const finish = (theme: ThemeVariants | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (theme) themeCache.set(url, theme)
      resolve(theme)
    }
    const timer = window.setTimeout(() => finish(null), IMAGE_LOAD_TIMEOUT_MS)
    image.onload = async () => {
      const theme = await extractThemeVariants(image)
      finish(theme)
    }
    image.onerror = () => {
      finish(null)
    }
    image.src = url
  })
}
