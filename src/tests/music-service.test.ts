import { describe, expect, it, vi } from 'vitest'
import { hasTrackLyricsSource, loadTrackLyrics } from '../services/lyrics'
import { loadConfiguredTracks, loadMusicConfig } from '../services/music'
import type { PublicMusicConfig } from '../../shared/music-config'
import { trackIdentity } from '../core/library/tracks'
import type { MusicProviderAdapter } from '../services/music-adapters/types'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, resolve, reject }
}

async function flushPromises() {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
}

describe('music service', () => {
  it('loads the compiled public config without requesting the worker runtime config', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const config = loadMusicConfig()

    expect(config.siteName).toBe('Meliora')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps successful sources and local tracks when one source fails', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://test/api',
      playlists: [
        { server: 'netease', playlistId: 'one' },
        { server: 'tencent', playlistId: 'two' },
      ],
      localTracks: [
        {
          id: 'local',
          title: 'Local Song',
          artist: 'Artist',
          audio: '/music/local.mp3',
          cover: '/local-cover.jpg',
        },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([{ title: 'Remote Song', author: 'Singer', url: '/remote.mp3' }]),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response('failed', { status: 500 })),
    )

    const result = await loadConfiguredTracks(config)
    expect(result.playlists.find((item) => item.id === 'local')?.cover).toBe('/local-cover.jpg')
    expect(result.failedSources).toBe(1)
    expect(result.tracks.map((track) => track.title)).toEqual(['Remote Song', 'Local Song'])
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      'https://test/api?server=netease&type=playlist&id=one',
      'https://test/api?server=tencent&type=playlist&id=two',
    ])
  })

  it('loads remote tracks through the configured adapter contract', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://custom.example.com/music',
      playlists: [
        { server: 'netease', playlistId: 'adapter-source', name: '夜航', cover: '/night.jpg' },
      ],
      localTracks: [],
    }
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const adapter: MusicProviderAdapter<PublicMusicConfig['playlists'][number]> = {
      id: 'custom',
      load: vi.fn().mockResolvedValue([
        {
          id: 'custom:adapter-source:1',
          title: 'Adapter Song',
          artist: 'Adapter Artist',
          audioUrl: 'https://cdn.example.com/adapter.mp3',
          kind: 'remote',
        },
      ]),
    }

    const result = await loadConfiguredTracks(config, {
      adapters: {
        meting: adapter,
      },
    })

    expect(result).toEqual({
      playlists: [
        {
          id: 'netease:adapter-source',
          label: '夜航',
          platform: '网易云音乐',
          cover: '/night.jpg',
          trackKeys: [trackIdentity(result.tracks[0]!)],
        },
      ],
      failedSources: 0,
      tracks: [
        {
          id: 'custom:adapter-source:1',
          title: 'Adapter Song',
          artist: 'Adapter Artist',
          audioUrl: 'https://cdn.example.com/adapter.mp3',
          kind: 'remote',
        },
      ],
    })
    expect(adapter.load).toHaveBeenCalledWith(config.playlists[0], {
      apiEndpoint: 'https://custom.example.com/music',
      timeoutMs: 8000,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['tencent', 'netease'] as const)(
    'includes a %s album in the library with playable Meting resources',
    async (server) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          Response.json({
            name: '测试专辑',
            cover: '/album.png',
            tracks: [{ id: '123', title: '单曲', artist: '歌手' }],
          }),
        ),
      )
      const result = await loadConfiguredTracks({
        siteName: 'test',
        apiEndpoint: 'https://test/api',
        localTracks: [],
        playlists: [{ server, type: 'album', playlistId: '42' }],
      })
      expect(fetch).toHaveBeenCalledWith(
        `/api/playlist?server=${server}&id=42&type=album`,
        expect.anything(),
      )
      expect(result.playlists[0]).toMatchObject({
        id: `${server}:album:42`,
        label: '测试专辑',
        cover: '/album.png',
      })
      expect(result.tracks[0]).toMatchObject({
        album: '测试专辑',
        title: '单曲',
        audioUrl: `https://test/api?server=${server}&type=url&id=123`,
      })
      expect(hasTrackLyricsSource(result.tracks[0]!)).toBe(true)
    },
  )

  it('publishes local tracks while all remote concurrency slots are waiting', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://api.example.com',
      playlists: ['one', 'two', 'three', 'four'].map((playlistId) => ({
        server: 'netease' as const,
        playlistId,
      })),
      localTracks: [{ id: 'local-fast', title: 'Local', artist: 'Artist', audio: '/local.mp3' }],
    }
    const pending = createDeferred<import('../core/types').Track[]>()
    const progress = vi.fn()
    const result = loadConfiguredTracks(config, {
      adapters: { meting: { id: 'slow', load: () => pending.promise } },
      onProgress: progress,
    })
    await flushPromises()
    expect(
      progress.mock.calls
        .at(-1)?.[0]
        .tracks.map((track: import('../core/types').Track) => track.id),
    ).toEqual(['local:local-fast'])
    pending.resolve([])
    expect((await result).tracks[0]?.id).toBe('local:local-fast')
  })

  it('keeps a displayed track identity when a slower source brings a duplicate', async () => {
    const pending = createDeferred<import('../core/types').Track[]>()
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://api.example.com',
      playlists: [{ server: 'netease', playlistId: 'slow' }],
      localTracks: [{ id: 'first', title: 'Same', artist: 'Artist', audio: '/local.mp3' }],
    }
    const progress = vi.fn()
    const result = loadConfiguredTracks(config, {
      adapters: { meting: { id: 'slow', load: () => pending.promise } },
      onProgress: progress,
    })
    await flushPromises()
    const first = progress.mock.calls.at(-1)?.[0].tracks[0]
    pending.resolve([
      {
        id: 'remote-late',
        title: 'Same',
        artist: 'Artist',
        audioUrl: '/remote.mp3',
        kind: 'remote',
      },
    ])
    const loaded = await result
    expect(loaded.tracks).toEqual([first])
    expect(loaded.playlists.map(({ id, trackKeys }) => [id, trackKeys])).toEqual([
      ['netease:slow', [trackIdentity(first)]],
      ['local', [trackIdentity(first)]],
    ])
    expect(first.id).toBe('local:first')
  })

  it('stops publishing and starting queued sources after cancellation', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://api.example.com',
      playlists: ['one', 'two', 'three', 'four'].map((playlistId) => ({
        server: 'netease' as const,
        playlistId,
      })),
      localTracks: [],
    }
    const pending = createDeferred<import('../core/types').Track[]>()
    const load = vi.fn(() => pending.promise)
    const controller = new AbortController()
    const progress = vi.fn()
    const result = loadConfiguredTracks(config, {
      adapters: { meting: { id: 'slow', load } },
      signal: controller.signal,
      onProgress: progress,
    })
    controller.abort()
    pending.resolve([])
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(load).toHaveBeenCalledTimes(3)
    expect(progress).not.toHaveBeenCalled()
  })

  it('limits configured source loading concurrency while preserving result order and failures', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://custom.example.com/music',
      playlists: [
        { server: 'netease', playlistId: 'one' },
        { server: 'netease', playlistId: 'two' },
        { server: 'netease', playlistId: 'three' },
        { server: 'netease', playlistId: 'four' },
        { server: 'netease', playlistId: 'five' },
      ],
      localTracks: [],
    }
    const deferredLoads = config.playlists.map(() =>
      createDeferred<
        Awaited<ReturnType<MusicProviderAdapter<PublicMusicConfig['playlists'][number]>['load']>>
      >(),
    )
    let activeLoads = 0
    let maxActiveLoads = 0
    const adapter: MusicProviderAdapter<PublicMusicConfig['playlists'][number]> = {
      id: 'limited',
      load: vi.fn((playlist) => {
        const sourceIndex = config.playlists.indexOf(playlist)
        activeLoads += 1
        maxActiveLoads = Math.max(maxActiveLoads, activeLoads)
        return deferredLoads[sourceIndex]!.promise.finally(() => {
          activeLoads -= 1
        })
      }),
    }

    const loading = loadConfiguredTracks(config, {
      adapters: {
        meting: adapter,
      },
    })
    await flushPromises()

    expect(adapter.load).toHaveBeenCalledTimes(3)
    expect(maxActiveLoads).toBe(3)

    deferredLoads[2]!.resolve([
      {
        id: 'track-three',
        title: 'Three',
        artist: 'Artist',
        audioUrl: '/three.mp3',
        kind: 'remote',
      },
    ])
    await flushPromises()

    expect(adapter.load).toHaveBeenCalledTimes(4)
    expect(maxActiveLoads).toBe(3)

    deferredLoads[0]!.resolve([
      {
        id: 'track-one',
        title: 'One',
        artist: 'Artist',
        audioUrl: '/one.mp3',
        kind: 'remote',
      },
    ])
    await flushPromises()

    expect(adapter.load).toHaveBeenCalledTimes(5)
    expect(maxActiveLoads).toBe(3)

    deferredLoads[1]!.reject(new Error('source failed'))
    deferredLoads[3]!.resolve([
      {
        id: 'track-four',
        title: 'Four',
        artist: 'Artist',
        audioUrl: '/four.mp3',
        kind: 'remote',
      },
    ])
    deferredLoads[4]!.resolve([
      {
        id: 'track-five',
        title: 'Five',
        artist: 'Artist',
        audioUrl: '/five.mp3',
        kind: 'remote',
      },
    ])

    const result = await loading

    expect(result.failedSources).toBe(1)
    expect(result.tracks.map((track) => track.id)).toEqual([
      'track-one',
      'track-three',
      'track-four',
      'track-five',
    ])
    expect(maxActiveLoads).toBe(3)
  })

  it('loads local tracks through the local adapter and keeps lyric parsing out of the player', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://custom.example.com/music',
      playlists: [],
      localTracks: [
        {
          id: 'local-with-lyrics',
          title: 'Local With Lyrics',
          artist: 'Local Artist',
          audio: '/music/local.mp3',
          lyrics: '/lyrics/local.lrc',
        },
      ],
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('[00:01.00]Local line (本地翻译)', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await loadConfiguredTracks(config)
    const track = result.tracks[0]

    expect(track).toMatchObject({
      id: 'local:local-with-lyrics',
      title: 'Local With Lyrics',
      artist: 'Local Artist',
      audioUrl: '/music/local.mp3',
      kind: 'local',
    })
    expect(track).not.toHaveProperty('lyricsUrl')
    expect(track).not.toHaveProperty('lyricsLoader')
    expect(hasTrackLyricsSource(track)).toBe(true)
    const localLines = await loadTrackLyrics(track!)
    expect(localLines).toMatchObject([{ time: 1, text: 'Local line', translation: '本地翻译' }])
    // 普通 LRC 没有字级时间轴,不合成音节,渲染层按整行高亮
    expect(localLines[0]?.words).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/lyrics/local.lrc',
      expect.objectContaining({ cache: 'force-cache' }),
    )
  })

  it('keeps lyrics from a duplicate source when the first duplicate has no lyrics', async () => {
    const config: PublicMusicConfig = {
      siteName: 'test',
      apiEndpoint: 'https://custom.example.com/music',
      playlists: [],
      localTracks: [
        {
          id: 'first',
          title: 'Duplicate Song',
          artist: 'Same Artist',
          audio: '/music/first.mp3',
        },
        {
          id: 'second',
          title: 'Duplicate Song',
          artist: 'Same Artist',
          audio: '/music/second.mp3',
          lyrics: '/lyrics/second.lrc',
        },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('[00:02.00]Merged lyric', { status: 200 })),
    )

    const result = await loadConfiguredTracks(config)
    const track = result.tracks[0]

    expect(result.tracks).toHaveLength(1)
    expect(track?.id).toBe('local:first')
    expect(hasTrackLyricsSource(track)).toBe(true)
    await expect(loadTrackLyrics(track!)).resolves.toMatchObject([
      { time: 2, text: 'Merged lyric' },
    ])
  })
})
