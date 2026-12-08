import { afterEach, describe, expect, it, vi } from 'vitest'
import { testMusicApi } from '../core/music-api-tester'
import type { ConfigPayload } from '../core/types'
import { CONFIG_LIMITS } from '../../shared/constants'

const CONFIG: ConfigPayload = {
  siteName: 'Meliora',
  apiEndpoint: 'https://music-api.example.com/playlist',
  playlists: [{ server: 'netease', playlistId: '123' }],
  localTracks: [],
}

describe('music api tester', () => {
  it('checks an album using a song from its platform track list', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          code: 0,
          data: {
            name: '专辑',
            list: [
              { songmid: 'song1', songname: '一' },
              { songmid: 'song2', songname: '二' },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json([{ title: '一', url: 'https://audio.example.com/song1' }]),
      )
    vi.stubGlobal('fetch', fetchMock)
    const response = await testMusicApi({
      ...CONFIG,
      playlists: [{ server: 'tencent', type: 'album', playlistId: '36062' }],
    })
    expect(await response.json()).toMatchObject({ ok: true, trackCount: 2 })
    expect(fetchMock.mock.calls[0]?.[0]).toContain('albumid=36062')
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://music-api.example.com/playlist?server=tencent&type=song&id=song1',
    )
  })
  it('rejects token-dependent playback before making an upstream request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]'))
    vi.stubGlobal('fetch', fetchMock)

    const response = await testMusicApi({ ...CONFIG, apiToken: 'private-token' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('暂不支持') })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves existing endpoint query parameters just like the player', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]'))
    vi.stubGlobal('fetch', fetchMock)

    const response = await testMusicApi({
      ...CONFIG,
      apiEndpoint: 'https://music-api.example.com/playlist?quality=high&id=old',
      apiToken: '   ',
    })
    expect((await response.json()).ok).toBe(true)
    const requested = new URL(String(fetchMock.mock.calls[0]?.[0]))
    expect(requested.searchParams.get('quality')).toBe('high')
    expect(requested.searchParams.getAll('id')).toEqual(['123'])
    expect(requested.searchParams.get('server')).toBe('netease')
    expect(requested.searchParams.has('token')).toBe(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps the timeout active while reading a stalled response body', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((_url, init) => {
        const stream = new ReadableStream({
          start(controller) {
            init.signal.addEventListener('abort', () =>
              controller.error(new DOMException('Aborted', 'AbortError')),
            )
          },
        })
        return Promise.resolve(new Response(stream))
      }),
    )
    const pending = testMusicApi(CONFIG)
    await vi.advanceTimersByTimeAsync(8001)
    const response = await pending
    expect((await response.json()).playlists[0].error).toBe('请求超时')
  })

  it('aborts an unconsumed error response body before returning', async () => {
    let signal: AbortSignal | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((_url, init) => {
        signal = init.signal
        return Promise.resolve(new Response(new ReadableStream(), { status: 500 }))
      }),
    )
    const response = await testMusicApi(CONFIG)
    expect((await response.json()).ok).toBe(false)
    expect(signal?.aborted).toBe(true)
  })

  it('does not follow redirects while testing a configured music API', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const response = await testMusicApi(CONFIG)
    const data = (await response.json()) as {
      ok: boolean
      playlists: Array<{ ok: boolean; status?: number; error?: string }>
    }

    expect(response.status).toBe(200)
    expect(data.ok).toBe(false)
    expect(data.playlists[0]).toMatchObject({
      ok: false,
      status: 302,
      error: '重定向已拒绝',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://music-api.example.com/playlist?server=netease&type=playlist&id=123',
      expect.objectContaining({ redirect: 'manual' }),
    )
  })

  it('rejects malformed playlist payloads before issuing a fetch', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await testMusicApi({ ...CONFIG, playlists: 'not-an-array' })
    const data = (await response.json()) as { error?: string; details?: string[] }

    expect(response.status).toBe(400)
    expect(data.error).toBe('配置校验失败')
    expect(data.details).toContain('playlists 必须是数组')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects test payloads that exceed the per-request playlist limit', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const playlists = Array.from({ length: CONFIG_LIMITS.MAX_TEST_PLAYLISTS + 1 }, (_, index) => ({
      server: 'netease' as const,
      playlistId: String(index),
    }))

    const response = await testMusicApi({ ...CONFIG, playlists })
    const data = (await response.json()) as { details?: string[] }

    expect(response.status).toBe(400)
    expect(data.details).toContain(`playlists 最多允许 ${CONFIG_LIMITS.MAX_TEST_PLAYLISTS} 项`)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops before reading an oversized remote response body', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response('[]', {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(CONFIG_LIMITS.MAX_TEST_RESPONSE_BYTES + 1),
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const response = await testMusicApi(CONFIG)
    const data = (await response.json()) as {
      ok: boolean
      playlists: Array<{ error?: string }>
    }

    expect(response.status).toBe(200)
    expect(data.ok).toBe(false)
    expect(data.playlists[0]?.error).toBe('响应数据过大')
  })
})
