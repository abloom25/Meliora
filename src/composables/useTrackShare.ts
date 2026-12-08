import type { Ref } from 'vue'
import type { Track } from '../core/types'
import type { TrackSharePlatform } from '../core/library/track-share'
import { webTrackShare } from '../platform/web/track-share'

export interface UseTrackShareOptions {
  currentTrack: Ref<Track | null>
  onTriggerHaptic: (style: 'light' | 'success') => void
  onShowNotice: (msg: string) => void
}

export function useTrackShare(
  options: UseTrackShareOptions,
  platform: TrackSharePlatform = webTrackShare,
) {
  const { currentTrack, onTriggerHaptic, onShowNotice } = options

  async function shareCurrentTrack(): Promise<void> {
    const track = currentTrack.value
    if (!track) return
    onTriggerHaptic('light')

    try {
      if ((await platform.shareTrack(track)) === 'copied') {
        onTriggerHaptic('success')
        onShowNotice('歌曲分享信息已复制')
      }
    } catch {
      onShowNotice('暂时无法分享这首歌曲')
    }
  }

  return {
    shareCurrentTrack,
    copyText: platform.copyText,
  }
}
