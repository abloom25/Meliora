import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useTrackShare } from '../composables/useTrackShare'
import type { Track } from '../core/types'
import { webTrackShare } from '../platform/web/track-share'

const track: Track = { id: '1', title: 'Song', artist: 'Artist', audioUrl: '/a.mp3', kind: 'local' }

describe('track sharing clipboard fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    Reflect.deleteProperty(document, 'execCommand')
  })

  it('uses legacy copy once when both native sharing and the clipboard are denied', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
    const writeText = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
    vi.stubGlobal('navigator', { share, clipboard: { writeText } })
    const legacyCopy = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: legacyCopy })
    await expect(webTrackShare.shareTrack(track)).resolves.toBe('copied')
    expect(share).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      `Song - Artist\n${share.mock.calls[0]![0].url}`,
    )
    expect(legacyCopy).toHaveBeenCalledExactlyOnceWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('leaves the clipboard alone when the user cancels native sharing', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'))
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { share, clipboard: { writeText } })
    await expect(webTrackShare.shareTrack(track)).resolves.toBe('cancelled')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('reports a copy through an injected platform', async () => {
    const onShowNotice = vi.fn()
    const onTriggerHaptic = vi.fn()
    const shareTrack = vi.fn(async () => 'copied' as const)
    const player = useTrackShare(
      { currentTrack: ref(track), onShowNotice, onTriggerHaptic },
      { shareTrack, copyText: vi.fn() },
    )
    await player.shareCurrentTrack()
    expect(shareTrack).toHaveBeenCalledExactlyOnceWith(track)
    expect(onShowNotice).toHaveBeenCalledExactlyOnceWith('歌曲分享信息已复制')
    expect(onTriggerHaptic.mock.calls).toEqual([['light'], ['success']])
  })

  it('rejects a failed legacy copy and removes its temporary textarea', async () => {
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false),
    })
    const { copyText } = useTrackShare({
      currentTrack: ref(null),
      onTriggerHaptic: vi.fn(),
      onShowNotice: vi.fn(),
    })
    await expect(copyText('share')).rejects.toThrow('Clipboard copy failed')
    expect(document.querySelector('textarea')).toBeNull()
  })
})
