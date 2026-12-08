import type { AlbumDetails, MusicServer } from '../../shared/music-config'
import { readJsonWithLimit } from './read-json-with-limit'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export async function fetchPlatformAlbum(server: MusicServer, id: string): Promise<AlbumDetails> {
  const netease = server === 'netease'
  const url = netease
    ? `https://music.163.com/api/v1/album/${encodeURIComponent(id)}`
    : `https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg?format=json&${/^\d+$/.test(id) ? 'albumid' : 'albummid'}=${encodeURIComponent(id)}`
  const response = await fetch(url, {
    headers: { Referer: netease ? 'https://music.163.com/' : 'https://y.qq.com/' },
    signal: AbortSignal.timeout(6000),
    redirect: 'manual',
  })
  if (!response.ok) throw new Error('专辑请求失败')
  const data = object(await readJsonWithLimit(response, 4 * 1024 * 1024))
  const album = object(netease ? data.album : data.data)
  const entries = netease ? data.songs : album.list
  const name = text(album.name)
  if (data.code !== (netease ? 200 : 0) || !name || !Array.isArray(entries)) {
    throw new Error('平台未返回专辑资料')
  }
  const cover = netease
    ? text(album.picUrl)
    : text(album.mid) &&
      `https://y.gtimg.cn/music/photo_new/T002R500x500M000${encodeURIComponent(text(album.mid))}.jpg`
  const tracks = entries.flatMap((entry: unknown) => {
    const song = object(entry)
    const id =
      netease && typeof song.id === 'number'
        ? String(song.id)
        : text(netease ? song.id : song.songmid)
    const title = text(netease ? song.name : song.songname)
    const artists = netease ? song.ar : song.singer
    const artist = Array.isArray(artists)
      ? artists
          .map((a: unknown) => text(object(a).name))
          .filter(Boolean)
          .join(' / ')
      : ''
    return id && title ? [{ id, title, artist }] : []
  })
  return {
    name,
    cover: /^https?:\/\//i.test(cover) ? cover.replace(/^http:/i, 'https:') : undefined,
    tracks,
  }
}
