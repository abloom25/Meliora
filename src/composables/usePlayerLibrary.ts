import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { usePlayerStore } from '../stores/player'
import { musicConfig } from '../config/music'
import { loadConfiguredTracks, loadMusicConfig, type LibraryPlaylist } from '../services/music'
import { filterTracks, trackIdentity, trackMatchesShareId } from '../core/library/tracks'
import { parseTrackShareTime, trackExcerpt, type TrackExcerpt } from '../core/library/track-share'
import type { Track } from '../core/types'
import { applySiteIntegrations } from '../platform/web/site-integrations'
import type { PublicMusicConfig } from '../../shared/music-config'
import { collectionKey, isMusicSourceEnabled } from '../../shared/music-sources'
import { usePlaylistDetails } from './usePlaylistDetails'

const ALL_TRACKS_ID = 'all'

/** 曲库加载、分享定位和站点配置应用；只有最新请求可以提交结果。 */
export function usePlayerLibrary(options: {
  showNotice: (message: string) => void
  clearNotice: () => void
  /** The audio owner pauses, selects and seeks; its normal pending seek clamps to media duration. */
  onOpenSharedTrack?: (track: Track, seconds: number | null, excerpt?: TrackExcerpt) => void
}) {
  const { showNotice, clearNotice, onOpenSharedTrack } = options
  const store = usePlayerStore()
  const runtimeConfig = ref<PublicMusicConfig>(musicConfig())
  const query = ref('')
  const loading = ref(true)
  const loadFailed = ref(false)
  const sourceWarning = ref('')
  const loadedPlaylists = shallowRef<LibraryPlaylist[]>([])
  const details = usePlaylistDetails(() =>
    isMusicSourceEnabled(runtimeConfig.value, 'meting')
      ? runtimeConfig.value.playlists.filter(
          (item) =>
            item.enabled !== false &&
            (item.type !== 'album' ||
              loadedPlaylists.value.some(
                (list) => list.id === collectionKey(item) && !list.trackKeys.length,
              )),
        )
      : [],
  )
  const playlists = computed(() => [
    { id: ALL_TRACKS_ID, label: '全部歌曲', platform: `共 ${store.tracks.length} 首` },
    ...loadedPlaylists.value.map((item) => {
      const metadata = details.get(item.id)
      return metadata
        ? { ...item, label: metadata.name, cover: metadata.cover || item.cover }
        : item
    }),
  ])
  const selectedPlaylistId = ref('')
  const albumKeys = computed(() => {
    const keys = new Map<string, string>()
    for (const list of loadedPlaylists.value) {
      if (list.type === 'album') for (const key of list.trackKeys) keys.set(key, list.id)
    }
    return keys
  })
  function albumKey(track: Track): string | undefined {
    return (
      albumKeys.value.get(trackIdentity(track)) ??
      (track.album?.trim()
        ? JSON.stringify([track.artist.trim().toLowerCase(), track.album.trim().toLowerCase()])
        : undefined)
    )
  }
  const albumSuccessors = computed(() => {
    const pairs = new Map<string, Set<string>>()
    for (const list of loadedPlaylists.value) {
      if (list.type !== 'album') continue
      for (let index = 1; index < list.trackKeys.length; index++) {
        const previous = list.trackKeys[index - 1]!
        const successors = pairs.get(previous) ?? new Set<string>()
        successors.add(list.trackKeys[index]!)
        pairs.set(previous, successors)
      }
    }
    return pairs
  })
  function isAlbumSuccessor(from: Track, to: Track): boolean {
    return albumSuccessors.value.get(trackIdentity(from))?.has(trackIdentity(to)) ?? false
  }
  const tracksByKey = computed(
    () => new Map(store.tracks.map((track) => [trackIdentity(track), track])),
  )
  const playlistTracks = computed(() => {
    if (selectedPlaylistId.value === ALL_TRACKS_ID) return store.tracks
    const playlist = loadedPlaylists.value.find((item) => item.id === selectedPlaylistId.value)
    if (!playlist) return []
    const byKey = tracksByKey.value
    return playlist.trackKeys.flatMap((key) => byKey.get(key) ?? [])
  })
  const filteredTracks = computed(() => filterTracks(playlistTracks.value, query.value))

  function updatePlaylists(next: LibraryPlaylist[]) {
    loadedPlaylists.value = next
    if (
      selectedPlaylistId.value !== ALL_TRACKS_ID &&
      !next.some((item) => item.id === selectedPlaylistId.value)
    ) {
      selectedPlaylistId.value =
        (next.find((item) => item.trackKeys.length) ?? next[0])?.id ?? ALL_TRACKS_ID
    }
  }

  function resolveSiteIcon(icon: string | undefined): string {
    if (!icon) return `${import.meta.env.BASE_URL}favicon.svg`
    if (/^(https?:|data:|blob:)/i.test(icon)) return icon
    const base = new URL(import.meta.env.BASE_URL, window.location.origin)
    return new URL(icon, base).href
  }

  function applySiteBrand(config: PublicMusicConfig) {
    document.title = `${config.siteName} · Music Player`
    const iconHref = resolveSiteIcon(config.siteIcon)
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']")
    if (!link) {
      link = document.createElement('link')
      link.rel = 'icon'
      document.head.appendChild(link)
    }
    link.href = iconHref
  }

  let loadTracksRequestId = 0
  let loadController: AbortController | null = null
  onBeforeUnmount(() => {
    loadTracksRequestId += 1
    loadController?.abort()
  })

  async function loadTracks() {
    // 并发防护:onMounted 与 TrackList 的 @reload(连点重试)可能并发触发,
    // 用单调递增的请求序号保证只有最新一次的结果落地,
    // 避免后完成的旧响应覆盖 曲库/加载状态/错误提示 等新状态。
    const requestId = ++loadTracksRequestId
    loadController?.abort()
    const controller = new AbortController()
    loadController = controller
    const progressive = store.tracks.length === 0
    loading.value = true
    sourceWarning.value = ''
    loadFailed.value = false
    clearNotice()
    try {
      const config = loadMusicConfig()
      runtimeConfig.value = config
      applySiteBrand(config)
      applySiteIntegrations(config)
      const url = new URL(window.location.href)
      const sharedTrackId = url.searchParams.get('share')
      const sharedTime = parseTrackShareTime(url.searchParams.get('t'))
      const excerpt = trackExcerpt(sharedTime, parseTrackShareTime(url.searchParams.get('end')))
      let shareResolved = false
      const resolveShare = (finished: boolean) => {
        if (!sharedTrackId || shareResolved) return
        const sharedTrack = store.tracks.find((track) => trackMatchesShareId(track, sharedTrackId))
        if (sharedTrack) {
          if (onOpenSharedTrack && excerpt) onOpenSharedTrack(sharedTrack, sharedTime, excerpt)
          else if (onOpenSharedTrack) onOpenSharedTrack(sharedTrack, sharedTime)
          else {
            // Without an audio owner there is no safe way to apply a pending seek.
            store.isPlaying = false
            store.selectTrack(sharedTrack, store.tracks)
          }
        }
        if (sharedTrack || finished) {
          shareResolved = true
          url.searchParams.delete('share')
          url.searchParams.delete('t')
          url.searchParams.delete('end')
          window.history.replaceState(
            window.history.state,
            '',
            `${url.pathname}${url.search}${url.hash}`,
          )
        }
      }
      const result = await loadConfiguredTracks(config, {
        signal: controller.signal,
        onProgress: (partial) => {
          if (requestId !== loadTracksRequestId || !progressive || !partial.tracks.length) return
          store.setTracks(partial.tracks, { complete: false })
          updatePlaylists(partial.playlists)
          loading.value = false
          resolveShare(false)
        },
      })
      if (requestId !== loadTracksRequestId) return
      store.setTracks(result.tracks)
      updatePlaylists(result.playlists)
      resolveShare(true)
      loadFailed.value = !result.tracks.length && result.failedSources > 0
      if (result.failedSources) {
        sourceWarning.value = `${result.failedSources} 个音乐源暂时无法载入`
        showNotice(
          loadFailed.value ? '音乐源加载失败,请检查接口或在曲库中重试' : sourceWarning.value,
        )
      } else if (!result.tracks.length) {
        showNotice('暂无可播放歌曲,请在管理后台添加音乐')
      }
    } catch {
      if (requestId !== loadTracksRequestId) return
      loadFailed.value = true
      showNotice('音乐列表载入失败,请稍后重试')
    } finally {
      // 只有最新一次请求才允许复位 loading;过期请求的 finally 不得触碰新请求的状态
      if (requestId === loadTracksRequestId) loading.value = false
    }
  }

  return {
    runtimeConfig,
    query,
    loading,
    loadFailed,
    sourceWarning,
    playlists,
    selectedPlaylistId,
    playlistTracks,
    isAlbumSuccessor,
    albumKey,
    filteredTracks,
    loadTracks,
  }
}
