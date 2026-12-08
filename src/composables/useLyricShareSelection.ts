import { ref, shallowRef, watch, type Ref } from 'vue'
import { MAX_SHARED_LYRIC_LINES, type LyricShareSelection } from '../core/lyrics/share'

export function useLyricShareSelection(
  currentTrackId: Readonly<Ref<string | null>>,
  panelActive: Readonly<Ref<boolean>>,
  showNotice: (message: string) => void,
) {
  const selection = shallowRef<LyricShareSelection | null>(null)
  const indices = ref<number[]>([])
  const open = ref(false)
  const previewOpen = ref(false)

  function start(source: LyricShareSelection): void {
    previewOpen.value = false
    selection.value = {
      track: { ...source.track },
      lines: source.lines.map((line) => ({ ...line })),
      index: source.index,
    }
    indices.value = [source.index]
    open.value = true
  }

  function toggleLine(index: number): void {
    if (!open.value || !selection.value?.lines[index]?.text.trim()) return
    if (indices.value.includes(index)) {
      indices.value = indices.value.filter((value) => value !== index)
    } else if (indices.value.length < MAX_SHARED_LYRIC_LINES) {
      indices.value = [...indices.value, index]
    } else {
      showNotice(`最多选择 ${MAX_SHARED_LYRIC_LINES} 句歌词`)
    }
  }

  function close(): void {
    open.value = false
    previewOpen.value = false
  }

  // Keep the card mounted during its leave animation. It may reopen before that animation ends.
  function release(): void {
    if (!open.value) selection.value = null
  }

  watch(currentTrackId, close, { flush: 'sync' })
  watch(panelActive, (active) => {
    if (!active) close()
  })

  return { selection, indices, open, previewOpen, start, toggleLine, close, release }
}
