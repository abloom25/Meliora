<script setup lang="ts">
  import { computed } from 'vue'
  import { textPalette, type TextGroup } from '../core/theme/text'
  import {
    THEME_STYLES,
    controlPalette,
    progressColors,
    type ThemeStyle,
    type ThemeVariants,
  } from '../core/theme/palette'
  import SegmentedControl from './SegmentedControl.vue'

  const props = defineProps<{
    variants: ThemeVariants
    target: 'buttons' | 'progress' | TextGroup
  }>()
  const names = {
    buttons: '按钮色板',
    progress: '进度条色板',
    metadataColors: '歌曲信息色板',
    lyricColors: '歌词色板',
  }
  const selected = defineModel<ThemeStyle>({ required: true })
  const labels: Record<ThemeStyle, string> = {
    mono: '单色',
    natural: '自然',
    soft: '柔和',
    balanced: '均衡',
    colorful: '多彩',
    contrast: '撞色',
  }

  const options = computed(() =>
    THEME_STYLES.map((style) => {
      if (props.target === 'progress') {
        const { start, middle, end } = progressColors(props.variants, style)
        return { style, gradient: `linear-gradient(90deg, ${start}, ${middle}, ${end})` }
      }
      const { primary, secondary, highlight } =
        props.target === 'buttons'
          ? controlPalette(props.variants[style], style)
          : textPalette(props.variants, style)
      return { style, dots: [primary, secondary, highlight] }
    }),
  )
</script>

<template>
  <div class="palette-picker">
    <SegmentedControl
      class="palette-options"
      :value="selected"
      :aria-label="names[target]"
      role="group"
      slide
    >
      <button
        v-for="option in options"
        :key="option.style"
        type="button"
        :aria-pressed="selected === option.style"
        @click="selected = option.style"
      >
        <span
          aria-hidden="true"
          class="theme-preview"
          :style="{ backgroundImage: option.gradient }"
        >
          <i
            v-for="(color, index) in option.dots"
            :key="index"
            :style="{ backgroundColor: color }"
          />
        </span>
        {{ labels[option.style] }}
      </button>
    </SegmentedControl>
  </div>
</template>

<style scoped lang="scss">
  .palette-picker {
    container-type: inline-size;
  }
  .palette-options {
    padding: 3px;
    border-radius: calc(12px * var(--player-control-scale, 1));
    background: rgb(0 0 0 / 0.14);
  }
  .palette-picker .palette-options button {
    flex-direction: column;
    min-height: 48px;
    padding-inline: 2px;
    font-size: 0.74rem;
  }
  .theme-preview {
    display: flex;
    justify-content: center;
    gap: 2px;
    width: min(100%, 36px);
    height: 8px;
    border-radius: calc(8px * var(--player-progress-roundness, 0.5));
  }
  .theme-preview i {
    width: 8px;
    border-radius: var(--player-button-radius, 50%);
  }
  @container (max-width: 17rem) {
    .palette-picker .palette-options {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
</style>
