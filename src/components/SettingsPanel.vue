<script setup lang="ts">
  import { Download, GitFork, PictureInPicture2, SlidersHorizontal } from '@lucide/vue'
  import { storeToRefs } from 'pinia'
  import { computed } from 'vue'
  import type { BeatBuildStatus } from '../core/analysis/beat-timeline'
  import { createThemeVariants, type ThemeVariants } from '../core/theme/palette'
  import { CORNER_LIMITS } from '../core/theme/corners'
  import { formatTrackDisplayTitle } from '../core/library/tracks'
  import type { LyricProviderSource, LyricStatus, SleepBoundary, Track } from '../core/types'
  import { useLibraryStore } from '../stores/library'
  import { bookmarkKey, type LyricBookmark } from '../core/lyrics/bookmarks'
  import { lyricShareTimeLabel } from '../core/lyrics/share'
  import { APP_VERSION } from '../generated/app-version'
  import { usePlayerStore, type ResettableSettingKey } from '../stores/player'
  import Collapse from './Collapse.vue'
  import BeatAnalysisSettings from './BeatAnalysisSettings.vue'
  import EqualizerPanel from './EqualizerPanel.vue'
  import SettingsTabs from './SettingsTabs.vue'
  import ButtonColorSettings from './ButtonColorSettings.vue'
  import TextColorSettings from './TextColorSettings.vue'
  import ColorStylePicker from './ColorStylePicker.vue'
  import SettingSlider from './SettingSlider.vue'
  import SettingToggleRow from './SettingToggleRow.vue'
  import SettingsSectionHeader from './SettingsSectionHeader.vue'
  import SleepTimerControl from './SleepTimerControl.vue'
  import SongInfoValue from './SongInfoValue.vue'
  import ToggleSwitch from './ToggleSwitch.vue'
  import ListeningStatsSection from './ListeningStatsSection.vue'
  import SongLyricsSettings from './SongLyricsSettings.vue'
  import CacheManagementSection from './CacheManagementSection.vue'
  import type { ListeningStatsSummary } from '../platform/web/listening-history'
  import type { LyricCalibrationContext } from '../core/lyrics/calibration'
  import type { LyricPlaybackState } from '../core/lyrics/render-schedule'

  const REPO_URL = 'https://github.com/abloom25/Meliora'
  const debugSettingsAvailable = import.meta.env.DEV

  const store = usePlayerStore()
  const library = useLibraryStore()
  const { settings } = storeToRefs(store)

  // 各分组「恢复默认」覆盖的设置项。均衡器有自己的预设,不在这里重置
  const PLAYBACK_KEYS: readonly ResettableSettingKey[] = ['volume', 'playMode', 'loudnessMode']
  const TRANSITION_KEYS: readonly ResettableSettingKey[] = [
    'smoothTrackChange',
    'autoTransitionMode',
    'preloadNextTrack',
    'skipOnError',
  ]
  const SYSTEM_KEYS: readonly ResettableSettingKey[] = [
    'adaptivePerformance',
    'tabCoordination',
    'syncTabPlayback',
  ]
  const LYRICS_KEYS: readonly ResettableSettingKey[] = [
    'lyricScale',
    'lyricAnimation',
    'lyricSpring',
    'lyricTranslation',
    'lyricRomanization',
    'lyricWindowScale',
    'progressLyricPreview',
  ]
  const DISPLAY_KEYS: readonly ResettableSettingKey[] = ['autoHideChrome']
  const cornerControls = [
    { key: 'cover', label: '封面圆角', unit: '%', initial: 9 },
    { key: 'button', label: '按钮圆角', unit: '%', initial: 50 },
    { key: 'progress', label: '进度条圆角', unit: '%', initial: 50 },
    { key: 'panel', label: '面板圆角', unit: 'px', initial: 26 },
    { key: 'card', label: '卡片圆角', unit: 'px', initial: 20 },
  ] as const
  const textSections = [
    {
      key: 'metadataColors',
      title: '歌曲信息配色',
      label: '自定义歌曲信息颜色',
      description: '歌名、歌手、专辑和播放时间',
    },
    {
      key: 'lyricColors',
      title: '歌词配色',
      label: '自定义歌词颜色',
      description: '已唱、当前、未唱、对唱、副歌词、翻译和音译',
    },
  ] as const
  const BACKGROUND_KEYS: readonly ResettableSettingKey[] = [
    'dynamicBackground',
    'backgroundStyle',
    'flowSpeed',
    'flowTexture',
    'flowBrightness',
    'beatFlash',
    'beatAnalysisMode',
    'lioraStyle',
    'backgroundBlur',
    'backgroundSaturation',
    'beatBrightness',
    'beatFlashRate',
    'beatVisualDelay',
  ]

  // 闪光延迟:0 表示只用按设备输出延迟的自动补偿;正值让画面更晚,负值更早
  const beatVisualDelayLabel = computed(() => {
    const value = Math.round(settings.value.beatVisualDelay)
    if (value === 0) return '自动'
    return `${value > 0 ? '+' : '−'}${Math.abs(value)} ms`
  })

  const volumeLabel = computed(() => `${Math.round(settings.value.volume * 100)}%`)
  const lyricScaleLabel = computed(() => `${Math.round(settings.value.lyricScale * 100)}%`)
  const separateWindowScale = computed({
    get: () => settings.value.lyricWindowScale !== null,
    set: (separate: boolean) => {
      settings.value.lyricWindowScale = separate ? settings.value.lyricScale : null
    },
  })
  const windowScale = computed({
    get: () => settings.value.lyricWindowScale ?? settings.value.lyricScale,
    set: (scale: number) => {
      settings.value.lyricWindowScale = scale
    },
  })
  const resumeTimeLabel = computed(() => {
    const time = Math.floor(store.resumePosition ?? 0)
    return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`
  })
  const lyricSpringLabel = computed(() => `×${settings.value.lyricSpring.toFixed(2)}`)
  const backgroundSaturationLabel = computed(
    () => `${Math.round(settings.value.backgroundSaturation * 100)}%`,
  )
  const beatIntensityLabel = computed(() => `${Math.round(settings.value.beatBrightness * 100)}%`)

  interface SleepTimerState {
    boundary?: SleepBoundary | null
    minutes: number
    remaining: number
    formatRemaining: (value: number) => string
  }

  /** 由 PlayerView 侧的 composable 决定的能力/状态,面板只读不管来源 */
  interface SettingsCapabilities {
    flowUnavailable?: boolean
    portableDevice: boolean
    fullscreenActive: boolean
    fullscreenSupported: boolean
    lyricsWindowSupported: boolean
    lyricsWindowOpen: boolean
    hasCurrentTrack: boolean
    canInstall: boolean
    isInstalled: boolean
    iosInstallAvailable: boolean
  }

  interface SongInfoState {
    track: Track | null
    duration: number
    lyricStatus: LyricStatus
    lyricSource: LyricProviderSource | null
    hasWordTiming: boolean
    loading?: boolean
    durationUnavailable?: boolean
  }

  const props = defineProps<{
    playModeText: string
    sleepTimer: SleepTimerState
    capabilities: SettingsCapabilities
    themeVariants?: ThemeVariants
    songInfo?: SongInfoState
    beatBuild?: BeatBuildStatus
    listeningStats?: ListeningStatsSummary
    clearListeningHistory?: () => Promise<void>
    getCalibrationLyrics?: () => LyricCalibrationContext | null
    getPlaybackState?: () => LyricPlaybackState
  }>()

  const palettes = computed(
    () => props.themeVariants ?? createThemeVariants({ r: 129, g: 216, b: 208 }),
  )

  const LYRIC_SOURCE_LABELS: Record<LyricProviderSource, string> = {
    amll: 'AMLL 逐字歌词库',
    netease: '网易云 YRC',
    qq: 'QQ 音乐 QRC',
    meting: 'Meting 歌词',
    local: '自定义歌词',
  }
  const MUSIC_KIND_LABELS: Record<Track['kind'], string> = {
    meting: 'Meting',
    remote: '自定义音源',
    local: '本地曲库',
  }
  const songTitle = computed(() =>
    props.songInfo?.track ? formatTrackDisplayTitle(props.songInfo.track) : '',
  )
  const songDuration = computed(() => {
    const duration = props.songInfo?.duration
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return ''
    const totalSeconds = Math.floor(duration)
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = (totalSeconds % 60).toString().padStart(2, '0')
    return hours > 0
      ? `${hours}:${minutes.toString().padStart(2, '0')}:${seconds}`
      : `${minutes}:${seconds}`
  })
  const lyricSourceLabel = computed(() => {
    const info = props.songInfo
    if (!info || info.lyricStatus === 'idle') return '尚未加载'
    if (info.lyricStatus === 'loading') return '正在加载'
    if (info.lyricStatus === 'empty') return '暂无歌词'
    if (info.lyricStatus === 'error') return '歌词加载失败'
    return info.lyricSource ? LYRIC_SOURCE_LABELS[info.lyricSource] : '来源未知'
  })
  const songInfoLoading = computed(() => !props.songInfo?.track && props.songInfo?.loading === true)
  const durationLoading = computed(
    () =>
      songInfoLoading.value ||
      Boolean(
        props.songInfo?.track &&
        !songDuration.value &&
        !props.songInfo.durationUnavailable &&
        Number.isFinite(props.songInfo.duration),
      ),
  )
  const lyricSourceLoading = computed(
    () => songInfoLoading.value || props.songInfo?.lyricStatus === 'loading',
  )
  const lyricSourceReady = computed(() =>
    Boolean(props.songInfo?.track && props.songInfo.lyricStatus === 'ready'),
  )
  const lyricSourceKey = computed(
    () => `${props.songInfo?.track?.id}:${lyricSourceLabel.value}:${props.songInfo?.hasWordTiming}`,
  )

  const emit = defineEmits<{
    cyclePlayMode: []
    sleepTimerChange: [value: number]
    sleepTimerCancel: []
    sleepBoundary: [mode: SleepBoundary | null]
    playBookmark: [mark: LyricBookmark]
    shareBookmark: [mark: LyricBookmark]
    toggleFullscreenMode: []
    openLyricsWindow: []
    installPwa: []
    showIosInstallGuide: []
    beatBuildRetry: []
  }>()
</script>

<template>
  <SettingsTabs>
    <template #playback>
      <section class="settings-section">
        <SettingsSectionHeader
          title="播放"
          resettable
          @reset="store.resetSettings(PLAYBACK_KEYS)"
        />
        <p v-if="store.hasResumePosition" class="resume-hint">
          上次听到 {{ resumeTimeLabel }}，点击播放后继续收听。
        </p>
        <SettingSlider
          v-model="settings.volume"
          label="音量"
          :value-text="volumeLabel"
          :min="0"
          :max="1"
          :step="0.01"
        >
          <template #icon><SlidersHorizontal :size="17" /></template>
        </SettingSlider>
        <SettingToggleRow
          :model-value="settings.loudnessMode !== 'off'"
          label="响度均衡"
          description="调低偏响曲目的音量"
          @update:model-value="settings.loudnessMode = $event ? 'track' : 'off'"
        />
        <Collapse :expanded="settings.loudnessMode !== 'off'">
          <SettingToggleRow
            :model-value="settings.loudnessMode === 'album'"
            label="按专辑均衡"
            description="同一专辑使用相同增益，保留曲目间的音量差异"
            @update:model-value="settings.loudnessMode = $event ? 'album' : 'track'"
          />
        </Collapse>
        <div class="setting-row">
          <span><strong>播放模式</strong><small>顺序 / 随机 / 单曲循环</small></span>
          <button class="value-button" @click="emit('cyclePlayMode')">
            {{ playModeText }}
          </button>
        </div>
        <SleepTimerControl
          :boundary="sleepTimer.boundary"
          :minutes="sleepTimer.minutes"
          :remaining="sleepTimer.remaining"
          :format-remaining="sleepTimer.formatRemaining"
          @boundary-change="emit('sleepBoundary', $event)"
          @change="emit('sleepTimerChange', $event)"
          @cancel="emit('sleepTimerCancel')"
        />
      </section>
      <section class="settings-section">
        <SettingsSectionHeader
          title="切歌与续播"
          resettable
          @reset="store.resetSettings(TRANSITION_KEYS)"
        />
        <SettingToggleRow
          v-model="settings.preloadNextTrack"
          label="预加载前后歌曲"
          description="当前歌曲载入后准备上一首和下一首"
        />
        <Collapse :expanded="settings.preloadNextTrack">
          <SettingToggleRow
            v-model="settings.smoothTrackChange"
            label="平滑切歌"
            description="切换歌曲时淡入淡出"
          />
          <SettingToggleRow
            :model-value="settings.autoTransitionMode === 'smart-mix'"
            label="智能混音"
            description="自动续播时按节拍衔接"
            @update:model-value="settings.autoTransitionMode = $event ? 'smart-mix' : 'standard'"
          />
          <SettingToggleRow
            v-model="settings.skipOnError"
            label="失败后自动跳过"
            description="继续尝试下一首歌曲"
          />
        </Collapse>
      </section>
      <EqualizerPanel
        :enabled="settings.equalizer.enabled"
        :preset="settings.equalizer.preset"
        :bands="settings.equalizer.bands"
        @update:enabled="settings.equalizer.enabled = $event"
        @update:preset="settings.equalizer.preset = $event"
        @update:bands="settings.equalizer.bands = $event"
      />
    </template>
    <template #lyrics>
      <section v-if="library.bookmarks.length" class="settings-section">
        <SettingsSectionHeader title="片段书签" />
        <div
          v-for="mark in library.bookmarks"
          :key="bookmarkKey(mark)"
          class="setting-row bookmark-row"
        >
          <button
            type="button"
            class="bookmark-play"
            :aria-label="'播放书签 ' + mark.name"
            @click="emit('playBookmark', mark)"
          >
            <strong>{{ mark.name }}</strong>
            <small
              >{{ mark.title }} · {{ lyricShareTimeLabel(mark.start) }}–{{
                lyricShareTimeLabel(mark.end)
              }}</small
            >
          </button>
          <button
            type="button"
            class="value-button"
            :aria-label="'复制片段链接 ' + mark.name"
            @click="emit('shareBookmark', mark)"
          >
            复制链接
          </button>
          <button
            type="button"
            class="value-button"
            :aria-label="'删除书签 ' + mark.name"
            @click="library.removeBookmark(mark)"
          >
            删除
          </button>
        </div>
      </section>
      <section class="settings-section">
        <SettingsSectionHeader title="歌词" resettable @reset="store.resetSettings(LYRICS_KEYS)" />
        <SettingSlider
          v-model="settings.lyricScale"
          label="歌词缩放"
          description="在适合当前窗口的字号上按比例调整"
          :value-text="lyricScaleLabel"
          :min="0.75"
          :max="1.5"
          :step="0.05"
        />
        <SettingToggleRow
          v-model="settings.lyricAnimation"
          label="歌词动画"
          description="开启牵拉、逐字扫光与状态切换动画"
        />
        <!-- 弹簧只在牵拉动画开着时才有作用对象 -->
        <Collapse :expanded="settings.lyricAnimation">
          <SettingSlider
            v-model="settings.lyricSpring"
            label="歌词弹簧"
            description="越大越紧绷利落,越小越绵软拖沓"
            :value-text="lyricSpringLabel"
            :min="0.5"
            :max="2"
            :step="0.05"
          />
        </Collapse>
        <SettingToggleRow
          v-model="settings.lyricTranslation"
          label="歌词翻译"
          description="显示歌词中解析出的翻译文本"
        />
        <SettingToggleRow
          v-model="settings.lyricRomanization"
          label="歌词罗马音"
          description="独立显示歌词中已有的罗马音或音译"
        />
        <template v-if="capabilities.lyricsWindowSupported">
          <SettingToggleRow
            v-model="separateWindowScale"
            label="小窗独立字号"
            description="关闭后，小窗跟随上面的歌词缩放比例"
          />
          <Collapse :expanded="separateWindowScale">
            <SettingSlider
              v-model="windowScale"
              label="小窗歌词缩放"
              :value-text="`${Math.round(windowScale * 100)}%`"
              :min="0.75"
              :max="1.5"
              :step="0.05"
            />
          </Collapse>
        </template>
        <SettingToggleRow
          v-if="!capabilities.portableDevice"
          v-model="settings.progressLyricPreview"
          label="进度条歌词预览"
          description="悬停进度条时显示对应时间的歌词"
        />
        <button
          v-if="capabilities.lyricsWindowSupported"
          class="setting-row window-setting-row"
          :class="{ active: capabilities.lyricsWindowOpen }"
          :disabled="!capabilities.hasCurrentTrack"
          @click="emit('openLyricsWindow')"
        >
          <span>
            <strong>歌词小窗</strong>
            <small>{{
              capabilities.lyricsWindowOpen
                ? '小窗已打开'
                : capabilities.hasCurrentTrack
                  ? '在独立小窗中显示歌曲与歌词'
                  : '选择歌曲后可用'
            }}</small>
          </span>
          <PictureInPicture2 :size="20" />
        </button>
      </section>
      <section class="settings-section song-info-section">
        <SettingsSectionHeader title="歌曲信息" />
        <!-- 固定信息槽位,异步字段只替换内容,不再插入/移除整行挤动下方设置。 -->
        <div class="song-info-content" :aria-busy="songInfoLoading">
          <p class="song-info-title" :title="songTitle">
            <SongInfoValue :loading="songInfoLoading" :value-key="songTitle">{{
              songTitle || '尚未选择歌曲'
            }}</SongInfoValue>
          </p>
          <p class="song-info-artist" :title="songInfo?.track?.artist">
            <SongInfoValue :loading="songInfoLoading" :value-key="songInfo?.track?.artist">{{
              songInfo?.track ? songInfo.track.artist || '未知歌手' : '选择歌曲后查看歌曲和歌词来源'
            }}</SongInfoValue>
          </p>
          <dl class="song-info-details">
            <div class="song-info-row">
              <dt>专辑</dt>
              <dd class="song-info-album" :title="songInfo?.track?.album">
                <SongInfoValue :loading="songInfoLoading" :value-key="songInfo?.track?.album">{{
                  songInfo?.track?.album || '未提供'
                }}</SongInfoValue>
              </dd>
            </div>
            <div class="song-info-row">
              <dt>时长</dt>
              <dd class="song-info-duration" :aria-busy="durationLoading">
                <SongInfoValue
                  :loading="durationLoading"
                  :value-key="songDuration"
                  loading-label="正在加载时长"
                >
                  {{ songDuration || (songInfo?.track ? '暂不可用' : '—') }}
                </SongInfoValue>
              </dd>
            </div>
            <div class="song-info-row">
              <dt>音乐类型</dt>
              <dd>
                <SongInfoValue :loading="songInfoLoading" :value-key="songInfo?.track?.kind">{{
                  songInfo?.track ? MUSIC_KIND_LABELS[songInfo.track.kind] : '—'
                }}</SongInfoValue>
              </dd>
            </div>
            <div
              class="song-info-row song-info-lyrics"
              aria-live="polite"
              aria-atomic="true"
              :aria-busy="lyricSourceLoading"
            >
              <dt>歌词来源</dt>
              <dd class="song-info-lyric-value">
                <SongInfoValue
                  :loading="lyricSourceLoading"
                  :value-key="lyricSourceKey"
                  loading-label="正在加载歌词来源"
                >
                  <span class="song-info-lyric-result">
                    <span class="song-info-source" :title="lyricSourceLabel">
                      {{ songInfo?.track ? lyricSourceLabel : '—' }}
                    </span>
                    <span v-if="lyricSourceReady" class="song-info-timing">
                      {{ songInfo?.hasWordTiming ? '逐字' : '逐行' }}
                    </span>
                  </span>
                </SongInfoValue>
              </dd>
            </div>
          </dl>
        </div>
        <SongLyricsSettings
          :get-calibration-lyrics="getCalibrationLyrics"
          :get-playback-state="getPlaybackState"
        />
      </section>
    </template>
    <template #appearance>
      <section class="settings-section">
        <SettingsSectionHeader title="显示" resettable @reset="store.resetSettings(DISPLAY_KEYS)" />
        <SettingToggleRow
          v-model="settings.autoHideChrome"
          label="自动隐藏上下控件"
          description="鼠标闲置 30 秒后只保留歌曲内容"
        />
        <div
          v-if="!capabilities.portableDevice && capabilities.fullscreenSupported"
          class="setting-row toggle-row"
        >
          <span
            ><strong>全屏模式</strong
            ><small>{{
              capabilities.fullscreenActive ? '已进入全屏' : '让播放器占满整个屏幕'
            }}</small></span
          >
          <ToggleSwitch
            :model-value="capabilities.fullscreenActive"
            aria-label="全屏模式"
            @update:model-value="emit('toggleFullscreenMode')"
          />
        </div>
      </section>
      <section class="settings-section corner-settings">
        <SettingsSectionHeader
          title="圆角"
          resettable
          @reset="store.resetSettings(['cornerRadii'])"
        />
        <SettingSlider
          v-for="{ key, label, unit, initial } in cornerControls"
          :key="key"
          :label="label"
          :model-value="settings.cornerRadii[key] ?? initial"
          :value-text="
            settings.cornerRadii[key] === null ? '自动' : `${settings.cornerRadii[key]}${unit}`
          "
          :min="0"
          :max="CORNER_LIMITS[key]"
          @update:model-value="settings.cornerRadii[key] = $event"
        >
          <template #icon>
            <span
              class="corner-sample"
              :class="key"
              :style="{
                '--sample-radius': (settings.cornerRadii[key] ?? initial) / CORNER_LIMITS[key],
              }"
              aria-hidden="true"
            />
          </template>
        </SettingSlider>
      </section>
      <section class="settings-section">
        <SettingsSectionHeader
          title="背景"
          resettable
          @reset="store.resetSettings(BACKGROUND_KEYS)"
        />
        <SettingToggleRow
          v-model="settings.dynamicBackground"
          label="动态封面背景"
          description="关闭后仅保留封面配色渐变"
        />
        <Collapse :expanded="settings.dynamicBackground">
          <div class="setting-row">
            <span>
              <strong>背景风格</strong>
              <small v-if="settings.backgroundStyle === 'flow' && capabilities.flowUnavailable">
                当前无法渲染流光，已使用经典封面
              </small>
            </span>
            <div class="background-styles" role="group" aria-label="背景风格">
              <button
                v-for="style in ['flow', 'classic'] as const"
                :key="style"
                type="button"
                :aria-pressed="settings.backgroundStyle === style"
                @click="settings.backgroundStyle = style"
              >
                {{ style === 'flow' ? '流光' : '经典封面' }}
              </button>
            </div>
          </div>
          <Collapse
            :expanded="
              settings.dynamicBackground &&
              settings.backgroundStyle === 'flow' &&
              !capabilities.flowUnavailable
            "
          >
            <SettingSlider
              v-model="settings.flowSpeed"
              label="流动速度"
              :value-text="`×${settings.flowSpeed.toFixed(2)}`"
              :min="0.25"
              :max="2"
              :step="0.05"
            />
            <SettingSlider
              v-model="settings.flowTexture"
              label="封面纹理"
              :value-text="`${Math.round(settings.flowTexture * 100)}%`"
              :min="0"
              :max="1"
              :step="0.05"
            />
            <SettingSlider
              v-model="settings.flowBrightness"
              label="背景亮度"
              :value-text="`${Math.round(settings.flowBrightness * 100)}%`"
              :min="0.5"
              :max="1.5"
              :step="0.05"
            />
          </Collapse>
          <SettingSlider
            v-model="settings.backgroundBlur"
            label="背景模糊"
            :value-text="`${settings.backgroundBlur}px`"
            :min="45"
            :max="130"
          />
          <SettingSlider
            v-model="settings.backgroundSaturation"
            label="背景饱和度"
            :value-text="backgroundSaturationLabel"
            :min="0.7"
            :max="1.8"
            :step="0.05"
          />
        </Collapse>
        <SettingToggleRow
          v-model="settings.beatFlash"
          label="节奏闪光"
          :description="
            settings.dynamicBackground
              ? '重音处背景更清晰，局部光影随音乐起伏'
              : '主题色光晕随音乐起伏'
          "
        />
        <!-- 闪光关掉后，相关的风格、亮度和延迟设置也一起收起。 -->
        <Collapse :expanded="settings.beatFlash">
          <BeatAnalysisSettings :status="beatBuild" @retry="emit('beatBuildRetry')" />
          <SettingSlider
            v-model="settings.beatBrightness"
            label="节奏强度"
            :value-text="beatIntensityLabel"
            :min="0"
            :max="0.65"
            :step="0.01"
          />
          <SettingSlider
            v-model="settings.beatVisualDelay"
            label="闪光延迟"
            description="闪光比声音早就调大,晚就调小"
            :value-text="beatVisualDelayLabel"
            :min="-100"
            :max="300"
            :step="10"
          />
        </Collapse>
      </section>
    </template>
    <template #colors="{ visited }">
      <template v-if="visited">
        <section class="settings-section color-section">
          <SettingsSectionHeader
            title="按钮配色"
            resettable
            @reset="store.resetSettings(['buttonColorEnabled', 'themeStyle', 'buttonColors'])"
          />
          <SettingToggleRow
            v-model="settings.buttonColorEnabled"
            label="自定义按钮颜色"
            description="分别调整各组按钮的常态色和悬停色"
          />
          <Collapse :expanded="settings.buttonColorEnabled" unmount-on-hide>
            <ButtonColorSettings :variants="palettes" />
          </Collapse>
        </section>
        <section
          v-for="section in textSections"
          :key="section.key"
          class="settings-section color-section"
        >
          <SettingsSectionHeader
            :title="section.title"
            resettable
            @reset="store.resetSettings([section.key])"
          />
          <SettingToggleRow
            v-model="settings[section.key].enabled"
            :label="section.label"
            :description="section.description"
          />
          <Collapse :expanded="settings[section.key].enabled" unmount-on-hide>
            <TextColorSettings :group="section.key" :variants="palettes" />
          </Collapse>
        </section>
        <section class="settings-section color-section">
          <SettingsSectionHeader
            title="进度条配色"
            resettable
            @reset="store.resetSettings(['progressColorEnabled', 'progressStyle'])"
          />
          <SettingToggleRow
            v-model="settings.progressColorEnabled"
            label="彩色进度条"
            description="关闭时仅在智能混音过渡中使用主题色"
          />
          <Collapse :expanded="settings.progressColorEnabled">
            <div class="progress-picker">
              <ColorStylePicker
                v-model="settings.progressStyle"
                :variants="palettes"
                target="progress"
              />
            </div>
          </Collapse>
        </section>
      </template>
    </template>
    <template #more="{ visited }">
      <section class="settings-section">
        <SettingsSectionHeader
          title="性能与多标签页"
          resettable
          @reset="store.resetSettings(SYSTEM_KEYS)"
        />
        <SettingToggleRow
          v-model="settings.adaptivePerformance"
          label="自动性能调整"
          description="卡顿或缓冲时，自动降低背景动效和预分析负担"
        />
        <SettingToggleRow
          v-model="settings.tabCoordination"
          label="多标签页协调"
          description="只让一个页面出声；关闭后，各页面独立播放"
        />
        <Collapse :expanded="settings.tabCoordination">
          <SettingToggleRow
            v-model="settings.syncTabPlayback"
            label="同步所有标签页播放"
            description="共享歌曲、歌词和进度，在任意页面控制播放"
          />
        </Collapse>
      </section>
      <ListeningStatsSection
        v-if="listeningStats && clearListeningHistory"
        :stats="listeningStats"
        :track="songInfo?.track"
        :on-clear="clearListeningHistory"
      />
      <CacheManagementSection v-if="visited" :current-track="songInfo?.track" />
      <section v-if="debugSettingsAvailable" class="settings-section">
        <SettingsSectionHeader title="调试" />
        <SettingToggleRow
          v-model="settings.debugPanelEnabled"
          label="播放器调试面板"
          description="开启后可从顶部查看播放与预分析状态"
        />
      </section>
      <section class="settings-section about-section">
        <SettingsSectionHeader title="关于" />
        <button
          v-if="capabilities.canInstall && !capabilities.isInstalled"
          class="setting-row install-row"
          @click="emit('installPwa')"
        >
          <span><strong>安装 Meliora</strong><small>添加到桌面并支持离线启动</small></span>
          <Download :size="19" />
        </button>
        <button
          v-if="capabilities.iosInstallAvailable && !capabilities.canInstall"
          class="setting-row install-row"
          @click="emit('showIosInstallGuide')"
        >
          <span><strong>安装 Meliora</strong><small>通过 Safari 分享菜单添加到主屏幕</small></span>
          <Download :size="19" />
        </button>
        <div class="about-block">
          <div class="about-headline">
            <span class="about-name">Meliora</span>
            <span class="about-version">v{{ APP_VERSION }}</span>
          </div>
          <a class="about-repo" :href="REPO_URL" target="_blank" rel="noopener noreferrer">
            <GitFork :size="16" />
            <span>GitHub 仓库</span>
          </a>
        </div>
      </section>
    </template>
  </SettingsTabs>
</template>

<style scoped lang="scss">
  .bookmark-play {
    min-width: 0;
    display: grid;
    gap: 3px;
    padding: 0;
    border: 0;
    color: inherit;
    background: transparent;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .resume-hint {
    padding: 0 14px;
    color: var(--text-subtle);
    font-size: 0.73rem;
    line-height: 1.6;
  }
  .settings-section {
    overflow: hidden;
    margin-top: 12px;
    border: 1px solid rgba(255, 255, 255, 0.11);
    border-radius: var(--player-card-radius, 22px);
    corner-shape: squircle;
    background: rgba(255, 255, 255, 0.075);
    box-shadow: inset 0 1px rgba(255, 255, 255, 0.045);
    backdrop-filter: blur(22px);
  }
  .setting-group,
  .setting-row {
    padding: 15px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.075);
  }
  // 分组标题后的第一项不画分隔线
  .settings-section-header + * {
    border-top: 0;
  }
  .corner-settings .setting-group {
    padding-block: 9px;
  }
  .corner-sample {
    display: block;
    width: 20px;
    height: 20px;
    border: 1px solid rgb(255 255 255 / 60%);
    border-radius: calc(10px * var(--sample-radius));
    background: color-mix(in srgb, var(--accent) 40%, transparent);
    &.progress {
      height: 8px;
      border-radius: calc(4px * var(--sample-radius));
    }
    &.panel {
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
    }
    &.card {
      height: 15px;
      border-radius: calc(6px * var(--sample-radius));
    }
  }
  .progress-picker {
    padding: 0 14px 15px;
  }
  .color-section .settings-section-header {
    padding-block: 9px 0;
  }
  .color-section > .setting-row {
    padding-block: 6px 12px;
    min-height: 48px;
  }
  .song-info-content {
    margin: 0;
    padding: 5px 14px 15px;
  }
  .song-info-title,
  .song-info-artist {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .song-info-title {
    --song-info-placeholder-width: 75%;
    --song-info-placeholder-height: 1em;
    color: rgba(255, 255, 255, 0.94);
    font-size: 0.93rem;
    font-weight: 650;
    line-height: 1.45;
    block-size: 1.45em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-info-artist {
    margin-top: 4px;
    color: var(--text-muted);
    font-size: 0.75rem;
    line-height: 1.5;
    block-size: 1.5em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-info-details {
    display: grid;
    gap: 10px;
    margin: 17px 0 0;
    font-size: 0.71rem;
    line-height: 1.5;
  }
  .song-info-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
    gap: 16px;
    min-block-size: 1.5em;
  }
  .song-info-row dt {
    color: var(--text-subtle);
    white-space: nowrap;
  }
  .song-info-row dd {
    margin: 0;
    color: var(--text-muted);
    text-align: right;
    min-inline-size: 0;
    block-size: 1.5em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-info-duration {
    --song-info-placeholder-width: 3.5em;
    font-variant-numeric: tabular-nums;
  }
  .song-info-lyrics {
    padding-top: 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.075);
  }
  .song-info-lyrics .song-info-lyric-value {
    block-size: 2em;
  }
  .song-info-lyric-result {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
  }
  .song-info-source {
    color: var(--text-muted);
    font-weight: 560;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .song-info-timing {
    flex: 0 0 auto;
    padding: 2px 6px;
    border-radius: var(--player-card-radius, 6px);
    background: rgba(255, 255, 255, 0.08);
    color: var(--text-muted);
    font-size: 0.6rem;
    box-sizing: border-box;
    text-align: center;
    min-block-size: 1.9em;
  }
  .about-section {
    margin-top: 14px;
  }
  .about-block {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 15px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.075);
  }
  .about-headline {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .about-name {
    color: #fff;
    font-size: 0.92rem;
    font-weight: 680;
    letter-spacing: -0.02em;
  }
  .about-version {
    color: var(--text-subtle);
    font-size: 0.68rem;
    font-variant-numeric: tabular-nums;
  }
  .about-repo {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 10px 14px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: calc(14px * var(--player-control-scale, 1));
    corner-shape: squircle;
    background: rgba(var(--accent-rgb), 0.16);
    color: var(--accent);
    font-size: 0.78rem;
    font-weight: 560;
    text-decoration: none;
    transition:
      background 0.2s cubic-bezier(0.16, 1, 0.3, 1),
      border-color 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .about-repo:hover {
    background: rgba(var(--accent-rgb), 0.28);
    border-color: rgba(var(--accent-rgb), 0.5);
  }
  .about-repo:active {
    transform: scale(0.98);
  }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
  }
  .setting-row > span {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .setting-row strong {
    color: #fff;
    font-size: 0.8rem;
    font-weight: 560;
  }
  .setting-row small {
    color: var(--text-subtle);
    font-size: 0.66rem;
  }
  .install-row {
    width: 100%;
    border-right: 0;
    border-bottom: 0;
    border-left: 0;
    background: transparent;
    color: rgba(255, 255, 255, 0.88);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .install-row svg {
    flex: 0 0 auto;
  }
  .window-setting-row {
    width: 100%;
    border-right: 0;
    border-bottom: 0;
    border-left: 0;
    background: transparent;
    color: rgba(255, 255, 255, 0.72);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .window-setting-row.active {
    color: rgba(255, 255, 255, 0.92);
    background: rgba(var(--accent-rgb), 0.1);
  }
  .window-setting-row:disabled {
    color: rgba(255, 255, 255, 0.22);
    cursor: default;
  }
  .background-styles {
    display: flex;
    flex-shrink: 0;
    padding: 3px;
    border-radius: calc(12px * var(--player-control-scale, 1));
    background: rgb(255 255 255 / 6%);
    button {
      min-height: 32px;
      padding: 0 12px;
      border: 0;
      border-radius: calc(9px * var(--player-control-scale, 1));
      background: transparent;
      color: var(--text-muted);
      font: inherit;
      font-size: 0.75rem;
      cursor: pointer;
      &[aria-pressed='true'] {
        background: rgb(255 255 255 / 15%);
        color: var(--text);
      }
      @media (pointer: coarse) {
        min-height: 40px;
      }
    }
  }
  .value-button {
    padding: 7px 10px;
    border: 0;
    border-radius: calc(12px * var(--player-control-scale, 1));
    corner-shape: squircle;
    background: rgba(var(--accent-rgb), 0.12);
    color: rgba(255, 255, 255, 0.9);
    font-size: 0.68rem;
    cursor: pointer;
  }

  @media (max-width: 720px) {
    .settings-section {
      margin-top: 9px;
      border-radius: var(--player-card-radius, 20px);
    }
    .song-info-content {
      padding: 4px 12px 13px;
    }
    .setting-group,
    .setting-row {
      padding: 13px 12px;
    }
    .setting-row {
      gap: 14px;
    }
    .setting-row strong {
      font-size: 0.76rem;
    }
    .setting-row small {
      font-size: 0.62rem;
      line-height: 1.35;
    }
    .value-button {
      padding: 7px 10px;
      flex: 0 0 auto;
    }
  }

  @media (max-width: 360px), (max-height: 700px) and (max-width: 720px) {
    .settings-section {
      margin-top: 7px;
      border-radius: var(--player-card-radius, 18px);
    }
    .song-info-content {
      padding: 4px 10px 11px;
    }
    .setting-group,
    .setting-row {
      padding: 11px 10px;
    }
  }
</style>
