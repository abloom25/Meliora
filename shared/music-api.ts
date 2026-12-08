import type { MetingPlaylistConfig, MusicServer } from './music-config'

export function collectionDetailsUrl(item: MetingPlaylistConfig): string {
  const params = new URLSearchParams({ server: item.server, id: item.playlistId.trim() })
  if (item.type === 'album') params.set('type', 'album')
  return '/api/playlist?' + params
}

export function buildMetingPlaylistUrl(
  apiEndpoint: string,
  playlist: MetingPlaylistConfig,
): string {
  return buildMetingResourceUrl(
    apiEndpoint,
    playlist.server,
    playlist.type ?? 'playlist',
    playlist.playlistId,
  )
}

export function buildMetingResourceUrl(
  apiEndpoint: string,
  server: MusicServer,
  type: 'playlist' | 'album' | 'song' | 'url' | 'lrc',
  id: string,
): string {
  const baseUrl = 'https://meliora.local'
  const isAbsoluteUrl = /^[a-z][a-z\d+.-]*:/i.test(apiEndpoint)
  const isProtocolRelativeUrl = apiEndpoint.startsWith('//')
  const url = new URL(apiEndpoint, baseUrl)

  url.searchParams.set('server', server)
  url.searchParams.set('type', type)
  url.searchParams.set('id', id)

  if (isAbsoluteUrl) return url.toString()
  if (isProtocolRelativeUrl) return `//${url.host}${url.pathname}${url.search}${url.hash}`

  const pathname = apiEndpoint.startsWith('/') ? url.pathname : url.pathname.replace(/^\//, '')
  return `${pathname}${url.search}${url.hash}`
}
