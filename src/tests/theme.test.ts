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
  it('shares in-flight work and caches a completed empty sample without resampling', async () => {
    const { image, context, bitmap } = setup((id) => ({ id, theme: null }))
    const { extractThemeVariants } = await import('../platform/web/theme')
    const both = await Promise.all([extractThemeVariants(image), extractThemeVariants(image)])
    expect(both).toEqual([null, null])
    expect(await extractThemeVariants(image)).toBeNull()
    expect(bitmap).toHaveBeenCalledOnce()
    expect(context).not.toHaveBeenCalled()
  })

  it('retries after both the worker and the main thread fail to read a cover', async () => {
    const theme = createThemeVariants({ r: 170, g: 75, b: 90 })
    const { image, context, bitmap } = setup((id) => (id === 1 ? { id } : { id, theme }))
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
