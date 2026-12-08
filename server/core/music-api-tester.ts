import type { ConfigPayload } from './types'
import { validateMusicConfig } from '../../shared/config-schema'
import { CONFIG_LIMITS } from '../../shared/constants'
import { buildMetingPlaylistUrl, buildMetingResourceUrl } from '../../shared/music-api'
import { fetchPlatformAlbum } from './album'
import { getPlaybackSupportError } from '../../shared/playback-support'
import { jsonResponse } from './http'
import { ResponseTooLargeError, readJsonWithLimit } from './read-json-with-limit'

interface PlaylistApiCheck {
  server: string
  playlistId: string
  ok: boolean
  status?: number
  trackCount: number
  error?: string
}

interface MusicApiTestResult {
  ok: boolean
  playlistCount: number
  failedPlaylists: number
  trackCount: number
  playlists: PlaylistApiCheck[]
}

const TEST_TIMEOUT_MS = 8000
const PLAYLIST_CONCURRENCY = 3

async function fetchWithTimeout(url: string): Promise<{ response: Response; cleanup: () => void }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'manual' })
    return {
      response,
      cleanup: () => {
        clearTimeout(timer)
        controller.abort()
      },
    }
  } catch (error) {
    clearTimeout(timer)
    throw error
  }
}

async function runLimited<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>,
  concurrency = PLAYLIST_CONCURRENCY,
): Promise<R[]> {
  const results: R[] = []
  let cursor = 0

  async function runNext(): Promise<void> {
    const index = cursor
    cursor += 1
    if (index >= items.length) return
    results[index] = await worker(items[index])
    await runNext()
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => runNext()))
  return results
}

async function testPlaylistApi(
  config: ConfigPayload,
  playlist: ConfigPayload['playlists'][number],
): Promise<PlaylistApiCheck> {
  let cleanup = () => {}
  try {
    const album =
      playlist.type === 'album'
        ? await fetchPlatformAlbum(playlist.server, playlist.playlistId)
        : undefined
    const firstTrack = album?.tracks[0]
    if (album && !firstTrack) {
      return {
        server: playlist.server,
        playlistId: playlist.playlistId,
        ok: false,
        trackCount: 0,
        error: '专辑没有公开曲目',
      }
    }
    const url = firstTrack
      ? buildMetingResourceUrl(config.apiEndpoint, playlist.server, 'song', firstTrack.id)
      : buildMetingPlaylistUrl(config.apiEndpoint, playlist)
    const fetched = await fetchWithTimeout(url)
    cleanup = fetched.cleanup
    const response = fetched.response
    if (response.status >= 300 && response.status < 400) {
      return {
        server: playlist.server,
        playlistId: playlist.playlistId,
        ok: false,
        status: response.status,
        trackCount: 0,
        error: '重定向已拒绝',
      }
    }
    if (!response.ok) {
      return {
        server: playlist.server,
        playlistId: playlist.playlistId,
        ok: false,
        status: response.status,
        trackCount: 0,
        error: `HTTP ${response.status}`,
      }
    }

    const payload = await readJsonWithLimit(response, CONFIG_LIMITS.MAX_TEST_RESPONSE_BYTES)
    if (
      !Array.isArray(payload) ||
      (album && !payload.some((track) => typeof track?.url === 'string' && track.url))
    ) {
      return {
        server: playlist.server,
        playlistId: playlist.playlistId,
        ok: false,
        status: response.status,
        trackCount: 0,
        error: '响应不是歌曲列表',
      }
    }

    return {
      server: playlist.server,
      playlistId: playlist.playlistId,
      ok: true,
      status: response.status,
      trackCount: album?.tracks.length ?? payload.length,
    }
  } catch (error) {
    return {
      server: playlist.server,
      playlistId: playlist.playlistId,
      ok: false,
      trackCount: 0,
      error:
        error instanceof DOMException && error.name === 'AbortError'
          ? '请求超时'
          : error instanceof ResponseTooLargeError
            ? '响应数据过大'
            : '请求失败',
    }
  } finally {
    cleanup()
  }
}

export async function testMusicApi(input: unknown): Promise<Response> {
  const validation = validateMusicConfig(input, {
    maxPlaylists: CONFIG_LIMITS.MAX_TEST_PLAYLISTS,
    maxLocalTracks: CONFIG_LIMITS.MAX_LOCAL_TRACKS,
  })
  if (!validation.valid || !validation.config) {
    return jsonResponse({ error: '配置校验失败', details: validation.errors }, 400)
  }
  const config = validation.config
  const playbackError = getPlaybackSupportError(config)
  if (playbackError) return jsonResponse({ error: playbackError }, 400)

  const playlists: ConfigPayload['playlists'] = config.playlists.filter(
    (playlist) => playlist.enabled !== false && playlist.playlistId.trim(),
  )
  if (!playlists.length) {
    return jsonResponse({ error: '请先添加一个启用的歌单或专辑' }, 400)
  }

  const results = await runLimited(playlists, (playlist) => testPlaylistApi(config, playlist))
  const summary: MusicApiTestResult = {
    ok: results.every((item) => item.ok),
    playlistCount: results.length,
    failedPlaylists: results.filter((item) => !item.ok).length,
    trackCount: results.reduce((total, item) => total + item.trackCount, 0),
    playlists: results,
  }

  return jsonResponse(summary)
}
