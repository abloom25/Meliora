import { LruCache } from '../../core/util/lru-cache'
import { THEME_SAMPLE_SIZE as SAMPLE_SIZE, type ThemeVariants } from '../../core/theme/palette'
import { sampleCover, type CoverAppearance } from '../../core/theme/flow-cover'
import type { ThemeResponse } from '../../workers/theme-extractor.worker'
import { shareCoverFallbackUrl } from '../../../shared/share-cover'

export type { ThemeVariants } from '../../core/theme/palette'
export { createThemeVariants } from '../../core/theme/palette'

const themeCache = new LruCache<string, CoverAppearance | null>(64)
const themeInFlight = new Map<string, Promise<CoverAppearance | null>>()
const WORKER_TIMEOUT_MS = 1500
// 图片既不 onload 也不 onerror(挂起)时的兜底,按失败路径处理
const IMAGE_LOAD_TIMEOUT_MS = 4000

// ===== Worker 单例（懒加载） =====
let workerInstance: Worker | null = null
let workerCreationFailed = false
let nextRequestId = 0
const pendingRequests = new Map<
  number,
  { resolve: (appearance: ThemeResponse['appearance']) => void; timer: number }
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
      const { id, appearance } = event.data
      const pending = pendingRequests.get(id)
      if (!pending) return
      window.clearTimeout(pending.timer)
      pendingRequests.delete(id)
      pending.resolve(appearance)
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

async function extractViaWorker(image: HTMLImageElement): Promise<ThemeResponse['appearance']> {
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
  return new Promise<ThemeResponse['appearance']>((resolve) => {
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

function extractOnMainThread(image: HTMLImageElement): ThemeResponse['appearance'] {
  const canvas = document.createElement('canvas')
  canvas.width = SAMPLE_SIZE
  canvas.height = SAMPLE_SIZE
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return undefined
    context.imageSmoothingQuality = 'medium'
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
    const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data
    return sampleCover(pixels)
  } catch {
    return undefined
  }
}

async function readAppearance(image: HTMLImageElement): Promise<ThemeResponse['appearance']> {
  const source = image.currentSrc || image.src
  const result = await extractViaWorker(image)
  if (result !== undefined) return result
  // 异步处理期间可复用同一个 img，不能把新图的主线程采样缓存到旧地址。
  if ((image.currentSrc || image.src) !== source) return undefined
  return extractOnMainThread(image)
}

/** 前景、流光和预加载共用一份采样。读图失败不缓存，下一次加载同 URL 时仍可重试。 */
export async function extractCoverAppearance(
  image: HTMLImageElement,
): Promise<CoverAppearance | null> {
  const cacheKey = image.currentSrc || image.src
  if (cacheKey) {
    const cached = themeCache.get(cacheKey)
    if (cached !== undefined) return cached
    const pending = themeInFlight.get(cacheKey)
    if (pending) return pending
  }

  const pending = (async () => {
    // QQ 音乐等 CDN 可显示图片但不允许画布取色。只复用歌词分享已有的白名单中转。
    const relay = shareCoverFallbackUrl(cacheKey, import.meta.env.DEV)
    let appearance = relay && !image.crossOrigin ? undefined : await readAppearance(image)
    if (appearance === undefined && relay) appearance = (await loadAppearance(relay)) ?? undefined
    if (cacheKey && appearance !== undefined) themeCache.set(cacheKey, appearance)
    return appearance ?? null
  })()

  if (!cacheKey) return pending

  themeInFlight.set(cacheKey, pending)
  try {
    return await pending
  } finally {
    themeInFlight.delete(cacheKey)
  }
}

export async function extractThemeVariants(image: HTMLImageElement): Promise<ThemeVariants | null> {
  return (await extractCoverAppearance(image))?.theme ?? null
}

function loadAppearance(url: string): Promise<CoverAppearance | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    let settled = false
    const finish = (appearance: CoverAppearance | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      image.onload = image.onerror = null
      if (!appearance) image.removeAttribute('src')
      resolve(appearance)
    }
    const timer = window.setTimeout(() => finish(null), IMAGE_LOAD_TIMEOUT_MS)
    image.onload = () => {
      void readAppearance(image).then(
        (result) => finish(result ?? null),
        () => finish(null),
      )
    }
    image.onerror = () => {
      finish(null)
    }
    image.src = url
  })
}

export async function loadThemeVariants(url: string): Promise<ThemeVariants | null> {
  if (themeCache.has(url)) return themeCache.get(url)?.theme ?? null
  const appearance = await loadAppearance(url)
  if (appearance) themeCache.set(url, appearance)
  return appearance?.theme ?? null
}
