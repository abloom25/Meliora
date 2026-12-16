import { afterEach, describe, expect, it, vi } from 'vitest'
import { artworkFilters, renderBackground } from '../platform/web/artwork-background'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  vi.stubGlobal('Worker', undefined)
  const drawImage = vi.fn()
  const context = {
    filter: 'none',
    drawImage,
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    globalAlpha: 1,
    fillStyle: 'black',
    globalCompositeOperation: 'source-over',
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  const image = new Image()
  Object.defineProperties(image, {
    naturalWidth: { value: 1000 },
    naturalHeight: { value: 1000 },
  })
  const canvases: [HTMLCanvasElement, HTMLCanvasElement] = [
    document.createElement('canvas'),
    document.createElement('canvas'),
  ]
  return { image, canvases, drawImage, context }
}

const settings = { width: 1920, height: 1080, blur: 80, saturation: 1.2 }

describe('canvas artwork background', () => {
  it.each([
    [45, 0.7, 1],
    [90, 1.15, 0.5],
    [130, 1.8, 0.25],
  ])(
    'preserves the resting image and only focuses the accent layer at %i px',
    (blur, saturation, scale) => {
      const [base, focus] = artworkFilters(blur, saturation, scale)
      expect(base).toBe(`blur(${blur * scale}px) saturate(${saturation})`)
      const match = /^blur\(([\d.]+)px\) saturate\(([\d.]+)\)$/.exec(focus)
      expect(Number(match?.[1])).toBeGreaterThanOrEqual(24 * scale)
      expect(Number(match?.[1])).toBeLessThan(blur * scale)
      expect(Number(match?.[2])).toBeGreaterThan(saturation)
    },
  )

  it('lifts black and limits white equally across channels on the focused image', async () => {
    const { image, canvases, context } = setup()
    const passes: [string, number][] = []
    context.drawImage.mockImplementation(() => {
      passes.push([context.globalCompositeOperation, context.globalAlpha])
    })
    context.fillRect.mockImplementation(() => {
      passes.push([context.globalCompositeOperation, context.globalAlpha])
    })
    expect(await renderBackground(image, canvases, settings, new AbortController().signal)).toBe(
      true,
    )
    expect(passes.slice(-4)).toEqual([
      ['source-over', 1],
      ['source-over', 1],
      ['screen', 0.85],
      ['source-atop', 0.29],
    ])
    expect(context.fillStyle).toBe('rgb(62 62 62)')
    expect(context.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 512, 288)
    expect(context.restore).toHaveBeenCalledOnce()
  })

  it('uses the same scaled filters and white point on worker results', async () => {
    const { image, canvases, context } = setup()
    const filters = vi.fn()
    const layers = [{ close: vi.fn() }, { close: vi.fn() }]
    const terminate = vi.fn()
    vi.stubGlobal('OffscreenCanvas', class {})
    vi.stubGlobal('createImageBitmap', async () => ({ close: vi.fn() }))
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: { data: { layers: typeof layers } }) => void
        postMessage(message: { filters: readonly string[] }) {
          filters(message.filters)
          this.onmessage?.({ data: { layers } })
        }
        terminate = terminate
      },
    )
    expect(await renderBackground(image, canvases, settings, new AbortController().signal)).toBe(
      true,
    )
    expect(filters).toHaveBeenCalledExactlyOnceWith(
      artworkFilters(settings.blur, settings.saturation, 512 / settings.width),
    )
    expect(context.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 512, 288)
    for (const layer of layers) expect(layer.close).toHaveBeenCalledOnce()
    expect(terminate).toHaveBeenCalledOnce()
  })

  it('limits both layers to 512 pixels while preserving aspect ratio', async () => {
    const { image, canvases } = setup()
    expect(await renderBackground(image, canvases, settings, new AbortController().signal)).toBe(
      true,
    )
    expect(canvases.map((canvas) => [canvas.width, canvas.height])).toEqual([
      [512, 288],
      [512, 288],
    ])
  })

  it('does not draw an aborted request', async () => {
    const { image, canvases, drawImage } = setup()
    const controller = new AbortController()
    controller.abort()
    expect(await renderBackground(image, canvases, settings, controller.signal)).toBe(false)
    expect(drawImage).not.toHaveBeenCalled()
  })

  it('keeps CSS fallback available when canvas filters are unsupported', async () => {
    const { image, canvases } = setup()
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    expect(await renderBackground(image, canvases, settings, new AbortController().signal)).toBe(
      false,
    )
  })

  it('cancels a pending worker without committing a stale result', async () => {
    const { image, canvases } = setup()
    const close = vi.fn()
    const terminate = vi.fn()
    let post!: () => void
    const posted = new Promise<void>((resolve) => {
      post = resolve
    })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close })),
    )
    vi.stubGlobal('OffscreenCanvas', class {})
    vi.stubGlobal(
      'Worker',
      class {
        postMessage = post
        terminate = terminate
      },
    )
    const controller = new AbortController()
    const pending = renderBackground(image, canvases, settings, controller.signal)
    await posted
    controller.abort()
    expect(await pending).toBe(false)
    expect(terminate).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(canvases[0].width).toBe(300)
  })
})
