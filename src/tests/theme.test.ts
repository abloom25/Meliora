import { afterEach, describe, expect, it, vi } from 'vitest'
import { createThemeVariants, THEME_SAMPLE_SIZE } from '../core/theme/palette'
import type { ThemeResponse } from '../workers/theme-extractor.worker'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

function setup(reply: (id: number) => ThemeResponse) {
  const bitmap = vi.fn(async () => ({ close: vi.fn() }))
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('createImageBitmap', bitmap)
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: ThemeResponse }) => void
      postMessage({ id }: { id: number }) {
        this.onmessage?.({ data: reply(id) })
      }
    },
  )
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const image = new Image()
  image.src = '/cover.png'
  return { image, context, bitmap }
}

describe('theme extraction', () => {
  it('shares a single allowlisted relay request for a display-only QQ cover and caches the result', async () => {
    const appearance = {
      theme: createThemeVariants({ r: 120, g: 55, b: 32 }),
      flow: new Uint8Array(8),
    }
    const { image, bitmap } = setup((id) => ({ id, appearance }))
    const relay = new Image()
    const createImage = vi.fn(function () {
      return relay
    })
    vi.stubGlobal('Image', createImage)
    image.src = 'https://y.gtimg.cn/music/photo_new/T002R300x300M000x.jpg'
    const { extractCoverAppearance } = await import('../platform/web/theme')
    const first = extractCoverAppearance(image)
    const second = extractCoverAppearance(image)
    expect(relay.getAttribute('src')).toBe(
      '/__meliora-dev/cover?url=' + encodeURIComponent(image.src),
    )
    relay.dispatchEvent(new Event('load'))
    expect(await first).toBe(appearance)
    expect(await second).toBe(appearance)
    expect(await extractCoverAppearance(image)).toBe(appearance)
    expect(bitmap).toHaveBeenCalledOnce()
    expect(createImage).toHaveBeenCalledOnce()
  })

  it('does not relay arbitrary external artwork after failed sampling', async () => {
    const { image } = setup((id) => ({ id }))
    image.src = 'https://example.com/music/photo_new/private.jpg'
    const { extractCoverAppearance } = await import('../platform/web/theme')
    const createImage = vi.fn()
    vi.stubGlobal('Image', createImage)
    expect(await extractCoverAppearance(image)).toBeNull()
    expect(createImage).not.toHaveBeenCalled()
  })

  it('shares in-flight work and caches a completed empty sample without resampling', async () => {
    const { image, context, bitmap } = setup((id) => ({ id, appearance: null }))
    const { extractThemeVariants } = await import('../platform/web/theme')
    const both = await Promise.all([extractThemeVariants(image), extractThemeVariants(image)])
    expect(both).toEqual([null, null])
    expect(await extractThemeVariants(image)).toBeNull()
    expect(bitmap).toHaveBeenCalledOnce()
    expect(context).not.toHaveBeenCalled()
  })

  it('retries after both the worker and the main thread fail to read a cover', async () => {
    const theme = createThemeVariants({ r: 170, g: 75, b: 90 })
    const appearance = { theme, flow: new Uint8Array(4) }
    const { image, context, bitmap } = setup((id) => (id === 1 ? { id } : { id, appearance }))
    const { extractThemeVariants } = await import('../platform/web/theme')
    expect(await extractThemeVariants(image)).toBeNull()
    expect(await extractThemeVariants(image)).toEqual(theme)
    expect(context).toHaveBeenCalledOnce()
    expect(bitmap).toHaveBeenCalledTimes(2)
  })

  it('uses the same palette logic on the main thread if worker sampling fails', async () => {
    const { image, context } = setup((id) => ({ id }))
    const data = new Uint8ClampedArray(THEME_SAMPLE_SIZE ** 2 * 4)
    data.fill(255)
    context.mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => ({ data }),
    } as unknown as CanvasRenderingContext2D)
    const { extractThemeVariants } = await import('../platform/web/theme')
    expect(await extractThemeVariants(image)).toEqual(
      createThemeVariants({ r: 255, g: 255, b: 255 }),
    )
  })
})
