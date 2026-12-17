/**
 * 主题色提取 Worker：在工作线程中处理 ImageBitmap 像素采样，避免阻塞主线程。
 *
 * 协议：
 *   主线程 → Worker:  { id: number, imageBitmap: ImageBitmap }
 *   Worker → 主线程:  成功返回 appearance（透明图为 null），读取失败省略 appearance。
 */

import { THEME_SAMPLE_SIZE as SAMPLE_SIZE } from '../core/theme/palette'
import { sampleCover, type CoverAppearance } from '../core/theme/flow-cover'

interface RequestMessage {
  id: number
  imageBitmap: ImageBitmap
}

export interface ThemeResponse {
  id: number
  appearance?: CoverAppearance | null
}

// 复用 OffscreenCanvas 节省每次创建的开销
let canvas: OffscreenCanvas | null = null
let context: OffscreenCanvasRenderingContext2D | null = null

self.addEventListener('message', (event: MessageEvent<RequestMessage>) => {
  const { id, imageBitmap } = event.data
  const response: ThemeResponse = { id }
  try {
    if (!canvas) {
      canvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE)
      context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) canvas = null
    }
    if (context) {
      context.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
      context.drawImage(imageBitmap, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
      const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data
      response.appearance = sampleCover(pixels)
    }
  } catch {
    // 读到跨域图片后画布会一直不可读，下次请求重新创建。
    canvas = null
    context = null
  } finally {
    imageBitmap.close()
  }
  ;(self as unknown as Worker).postMessage(
    response,
    response.appearance ? [response.appearance.flow.buffer] : [],
  )
})
