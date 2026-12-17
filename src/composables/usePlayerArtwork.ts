import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { Track, PlayerSettings } from '../core/types'
import { extractCoverAppearance } from '../platform/web/theme'
import { useThemeAccent } from './useThemeAccent'
import { useCoverCache } from './useCoverCache'

/** 主封面的解码、CORS 回退与主题色生命周期。 */
export function usePlayerArtwork(
  currentTrack: Readonly<Ref<Track | null>>,
  settings: Readonly<Ref<PlayerSettings>>,
) {
  let disposed = false
  let mainCoverImage: HTMLImageElement | null = null
  let coverRevision = 0
  const imageLoads = new WeakMap<
    HTMLImageElement,
    { coverUrl: string; revision: number; promise: Promise<void> }
  >()
  onBeforeUnmount(() => {
    disposed = true
    mainCoverImage = null
    coverRevision += 1
  })

  // Theme accent composable
  const { theme, themeVariants, applyTheme, resetTheme, cssTransitionSupported } = useThemeAccent()
  const flowCover = shallowRef<Uint8Array | null>(null)
  // 与实际就绪的纹理一起提交，慢封面到达前仍沿用上一首歌的流向。
  const flowTrackId = ref('')
  let sampledUrl = ''
  const samplingFailed = ref(false)
  function clearAppearance(): void {
    flowCover.value = null
    flowTrackId.value = sampledUrl = ''
    samplingFailed.value = Boolean(mainCoverItems.value.length)
    resetTheme()
  }

  // Cover cache composable (singleton)
  const {
    loadedCovers,
    failedCovers,
    mainCoverReadyTrackId,
    markCoverLoaded,
    markCoverFailed,
    markMainCoverReady,
    resetMainCover,
  } = useCoverCache()

  // 封面 CORS 回退:crossorigin="anonymous" 首次加载失败(CDN 不返回 CORS 头)时,
  // 移除 crossorigin 重新加载以保证显示。受支持的公开封面可通过同源中转取色。
  // 跨域权限由图片 URL 决定，同一张专辑封面只回退一次。
  const coverCorsRetry = ref(new Set<string>())
  const backgroundImage = computed(() => {
    const track = currentTrack.value
    if (!settings.value.dynamicBackground || !track?.cover || failedCovers.value.has(track.cover)) {
      return 'none'
    }
    // CSS url("...") 字符串需同时转义反斜杠与双引号,且顺序不能反:
    // 只转义引号时,URL 里的反斜杠会吞掉闭合引号,导致整条声明失效甚至解析异常。
    const escapedCover = track.cover.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    return `url("${escapedCover}")`
  })
  const mainCoverItems = computed(() => {
    const track = currentTrack.value
    if (!track?.cover || failedCovers.value.has(track.cover)) return []
    const corsKey = track.cover
    const corsRetried = coverCorsRetry.value.has(corsKey)
    return [
      {
        id: track.id,
        title: track.title,
        cover: track.cover,
        corsKey,
        corsRetried,
        key: `${corsKey}-${corsRetried}`,
      },
    ]
  })
  function isCurrentImage(image: HTMLImageElement, coverUrl: string, revision: number): boolean {
    return (
      !disposed &&
      image === mainCoverImage &&
      coverRevision === revision &&
      currentTrack.value?.cover === coverUrl &&
      image.getAttribute('src') === coverUrl
    )
  }

  async function decodeMainCover(
    image: HTMLImageElement,
    coverUrl: string,
    revision: number,
  ): Promise<void> {
    // 等图片完整解码完成后再标记 loaded：
    // 避免浏览器渲染半解码的图像（视觉上"从上往下"逐行加载的效果），
    // 让 fade-in transition 真正发生在一张完整图像上。
    let decoded = true
    try {
      await image.decode?.()
    } catch {
      // 部分浏览器对跨域 / data URL 图片会拒绝 decode()，
      // 已有有效像素时仍可显示，主题色回退；损坏图片不能被标记为就绪。
      decoded = false
    }
    if (!isCurrentImage(image, coverUrl, revision) || !image.complete || image.naturalWidth <= 0)
      return
    const trackId = currentTrack.value?.id
    if (!trackId) return
    markCoverLoaded(trackId, coverUrl)
    markMainCoverReady(trackId)
    // 首次加载失败也可能只是断网，同源重试成功后仍可取色。由采样层判定像素能否读取。
    if (!decoded) {
      clearAppearance()
      return
    }
    const appearance = await extractCoverAppearance(image).catch(() => null)
    if (!isCurrentImage(image, coverUrl, revision)) return
    if (!appearance) return clearAppearance()
    samplingFailed.value = false
    sampledUrl = coverUrl
    flowTrackId.value = currentTrack.value?.id ?? trackId
    flowCover.value = appearance.flow
    applyTheme(appearance.theme)
  }

  function ensureMainCoverReady(image: HTMLImageElement, trackId: string): Promise<void> {
    const coverUrl = image.getAttribute('src')
    const revision = coverRevision
    if (
      currentTrack.value?.id !== trackId ||
      !coverUrl ||
      !isCurrentImage(image, coverUrl, revision)
    )
      return Promise.resolve()
    const previous = imageLoads.get(image)
    if (previous?.coverUrl === coverUrl && previous.revision === revision) return previous.promise
    const promise = decodeMainCover(image, coverUrl, revision)
    imageLoads.set(image, { coverUrl, revision, promise })
    return promise
  }

  function reconcileMainCover(): void {
    const image = mainCoverImage
    const trackId = currentTrack.value?.id
    // 同 src 的节点可能被布局切换保留，或挂载时就已命中浏览器图片缓存。
    // 就绪状态来自实际 DOM 图像，不依赖一次性的 load 事件，也不借用曲库缩略图缓存。
    if (image && trackId && image.complete && image.naturalWidth > 0)
      void ensureMainCoverReady(image, trackId)
  }

  function setMainCoverImage(element: unknown): void {
    mainCoverImage = element instanceof HTMLImageElement ? element : null
    reconcileMainCover()
  }

  function handleMainCoverLoaded(trackId: string, event: Event): Promise<void> {
    const image = event.currentTarget
    return image instanceof HTMLImageElement
      ? ensureMainCoverReady(image, trackId)
      : Promise.resolve()
  }

  function rememberCoverCorsRetry(corsKey: string) {
    const next = new Set(coverCorsRetry.value)
    if (next.has(corsKey)) next.delete(corsKey)
    next.add(corsKey)
    while (next.size > 512) {
      const oldest = next.values().next().value
      if (!oldest) break
      next.delete(oldest)
    }
    coverCorsRetry.value = next
  }

  function handleMainCoverError(trackId: string, corsKey: string, event?: Event) {
    if (
      disposed ||
      (event && event.currentTarget !== mainCoverImage) ||
      !currentTrack.value?.cover ||
      currentTrack.value.cover !== corsKey ||
      currentTrack.value.id !== trackId
    )
      return
    coverRevision += 1
    resetMainCover()
    // crossorigin="anonymous" 模式下,CDN 不返回 Access-Control-Allow-Origin 会触发 onerror。
    // 首次失败时回退:记录 URL 并通过 :key 变化重建 <img>(移除 crossorigin),
    // 取色是否可用由采样层决定。
    // 已回退过仍失败说明资源本身不可用,走正常的 failedCovers 标记流程。
    if (!coverCorsRetry.value.has(corsKey)) {
      rememberCoverCorsRetry(corsKey)
      return
    }
    markCoverFailed(trackId, corsKey)
  }

  watch(
    [() => currentTrack.value?.id, () => mainCoverItems.value[0]?.cover],
    ([id, cover], [oldId, oldCover]) => {
      if (id && cover && cover === sampledUrl) flowTrackId.value = id
      if (cover && cover === oldCover && id && oldId && mainCoverReadyTrackId.value === oldId) {
        markMainCoverReady(id)
        return
      }
      if (cover && cover === oldCover) return
      coverRevision += 1
      resetMainCover()
      samplingFailed.value = false
      // 有下一张封面时保持上一帧，等新纹理准备好后在同一画布上交融。
      if (!cover) clearAppearance()
      void nextTick(reconcileMainCover)
    },
    // 曲库刷新会先删除旧 cover 再填回元信息；只观察这一批更新最终的身份，
    // 否则同 URL 的 img 被保留且不再发 load，前景却被永久重置成透明。
    { immediate: true },
  )

  return {
    theme,
    themeVariants,
    cssTransitionSupported,
    loadedCovers,
    failedCovers,
    markCoverLoaded,
    markCoverFailed,
    mainCoverReadyTrackId,
    backgroundImage,
    flowCover,
    flowTrackId,
    samplingFailed,
    mainCoverItems,
    setMainCoverImage,
    handleMainCoverLoaded,
    handleMainCoverError,
  }
}
