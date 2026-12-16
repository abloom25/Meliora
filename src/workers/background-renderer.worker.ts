interface BackgroundRequest {
  bitmap: ImageBitmap
  width: number
  height: number
  padding: number
  filters: readonly [string, string]
}

self.onmessage = (event: MessageEvent<BackgroundRequest>) => {
  const { bitmap, width, height, padding, filters } = event.data
  const layers: ImageBitmap[] = []
  try {
    for (const filter of filters) {
      const canvas = new OffscreenCanvas(width, height)
      // These small canvases are exported exactly once. A software backing store
      // avoids handing the window a cold, still-transparent GPU texture.
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context || !('filter' in context)) throw new Error('Canvas filters unavailable')
      context.filter = filter
      context.drawImage(bitmap, -padding, -padding)
      layers.push(canvas.transferToImageBitmap())
    }
    ;(self as unknown as Worker).postMessage({ layers }, layers)
  } catch {
    layers.forEach((layer) => layer.close())
    ;(self as unknown as Worker).postMessage({ layers: null })
  } finally {
    bitmap.close()
  }
}

export {}
