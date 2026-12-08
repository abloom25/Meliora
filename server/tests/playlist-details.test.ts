import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPlaylistDetails } from '../core/playlist-handler'

const request = (query: string) => new Request('https://meliora.test/api/playlist?' + query)
afterEach(() => vi.unstubAllGlobals())

describe('public playlist details', () => {
  it.each([
    [
      'netease',
      { code: 200, playlist: { name: '夜航', coverImgUrl: 'http://p1.music.126.net/1.jpg' } },
      'https://p1.music.126.net/1.jpg',
    ],
    [
      'tencent',
      { code: 0, cdlist: [{ dissname: '夜航', logo: 'https://y.gtimg.cn/2.jpg' }] },
      'https://y.gtimg.cn/2.jpg',
    ],
  ] as const)(
    'reads and caches %s playlist artwork independently of its tracks',
    async (platform, payload, cover) => {
      const fetch = vi.fn().mockResolvedValue(Response.json(payload))
      vi.stubGlobal('fetch', fetch)
      const query = 'server=' + platform + '&id=98765'
      for (let i = 0; i < 2; i++) {
        const result = await getPlaylistDetails(request(query))
        expect(await result.json()).toEqual({ name: '夜航', cover })
      }
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  it('rejects an unrecognized provider or ID before contacting a platform', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const query of [
      'server=other&id=1',
      'server=netease&id=abc',
      'server=netease&type=album&id=1/2',
      'server=tencent&type=album&id=a:b',
      'server=tencent&type=other&id=1',
    ]) {
      expect((await getPlaylistDetails(request(query))).status).toBe(400)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    {
      server: 'netease',
      id: '98765',
      path: '/api/v1/album/98765',
      data: {
        code: 200,
        album: { name: '专辑', picUrl: 'http://p1.music.126.net/a.jpg' },
        songs: [
          { id: 88, name: '曲二', ar: [{ name: '甲' }, { name: '乙' }] },
          { id: 77, name: '曲一', ar: [] },
        ],
      },
      cover: 'https://p1.music.126.net/a.jpg',
      ids: ['88', '77'],
    },
    {
      server: 'tencent',
      id: '00MID',
      path: 'albummid=00MID',
      data: {
        code: 0,
        data: {
          name: '专辑',
          mid: '00MID',
          list: [
            { songmid: 'songB', songname: '曲二', singer: [{ name: '甲' }, { name: '乙' }] },
            { songmid: 'songA', songname: '曲一', singer: [] },
          ],
        },
      },
      cover: 'https://y.gtimg.cn/music/photo_new/T002R500x500M00000MID.jpg',
      ids: ['songB', 'songA'],
    },
  ])(
    'reads $server album metadata and preserves platform order',
    async ({ server, id, path, data, cover, ids }) => {
      const fetch = vi.fn().mockResolvedValue(Response.json(data))
      vi.stubGlobal('fetch', fetch)
      const res = await getPlaylistDetails(request(`server=${server}&type=album&id=${id}`))
      expect(await res.json()).toEqual({
        name: '专辑',
        cover,
        tracks: [
          { id: ids[0], title: '曲二', artist: '甲 / 乙' },
          { id: ids[1], title: '曲一', artist: '' },
        ],
      })
      expect(fetch.mock.calls[0]?.[0]).toContain(path)
    },
  )
})
