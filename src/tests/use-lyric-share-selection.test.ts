import { nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useLyricShareSelection } from '../composables/useLyricShareSelection'
import { MAX_SHARED_LYRIC_LINES, type LyricShareSelection } from '../core/lyrics/share'

function makeSelection(): LyricShareSelection {
  return {
    track: { id: 'a', title: 'Song', artist: 'Artist', audioUrl: '/a.mp3', kind: 'local' },
    lines: Array.from({ length: MAX_SHARED_LYRIC_LINES + 2 }, (_, time) => ({
      time,
      text: time ? `Line ${time}` : ' ',
    })),
    index: 1,
  }
}

describe('lyric share selection lifecycle', () => {
  it('keeps a snapshot and limits selection to six nonblank lines', () => {
    const notice = vi.fn()
    const share = useLyricShareSelection(ref('a'), ref(true), notice)
    const source = makeSelection()
    share.start(source)
    source.lines[1]!.text = 'Changed'
    expect(share.selection.value?.lines[1]?.text).toBe('Line 1')
    share.toggleLine(0)
    for (let i = 2; i <= 7; i++) share.toggleLine(i)
    expect(share.indices.value).toEqual([1, 2, 3, 4, 5, 6])
    expect(notice).toHaveBeenCalledExactlyOnceWith('最多选择 6 句歌词')
    share.toggleLine(1)
    share.toggleLine(7)
    expect(share.indices.value).toEqual([2, 3, 4, 5, 6, 7])
  })

  it('closes on track or panel changes and ignores an old leave after reopening', async () => {
    const trackId = ref('a')
    const active = ref(true)
    const share = useLyricShareSelection(trackId, active, vi.fn())
    share.start(makeSelection())
    share.previewOpen.value = true
    trackId.value = 'b'
    expect(share.open.value).toBe(false)
    expect(share.previewOpen.value).toBe(false)
    expect(share.selection.value).not.toBeNull()
    const next = makeSelection()
    next.track.id = 'b'
    share.start(next)
    share.release()
    expect(share.selection.value?.track.id).toBe('b')
    active.value = false
    await nextTick()
    expect(share.open.value).toBe(false)
    share.release()
    expect(share.selection.value).toBeNull()
  })
})
