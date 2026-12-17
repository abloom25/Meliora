<script setup lang="ts">
  import { computed } from 'vue'
  import { storeToRefs } from 'pinia'
  import { usePlayerStore } from '../stores/player'
  import type { ThemeVariants } from '../core/theme/palette'
  import {
    TEXT_GROUPS,
    TEXT_TONES,
    textPalette,
    type TextGroup,
    type TextRole,
    type TextTone,
  } from '../core/theme/text'
  import ColorStylePicker from './ColorStylePicker.vue'
  import SegmentedControl from './SegmentedControl.vue'

  const props = defineProps<{ group: TextGroup; variants: ThemeVariants }>()
  const { settings } = storeToRefs(usePlayerStore())
  const selection = computed(() => settings.value[props.group])
  const palette = computed(() => textPalette(props.variants, selection.value.style))
  const labels: Record<TextRole, string> = {
    title: '歌名',
    artist: '歌手',
    album: '专辑',
    time: '播放时间',
    past: '已唱行',
    lyric: '当前行',
    upcoming: '未唱行',
    duet: '对唱',
    harmony: '副歌词',
    translation: '翻译',
    roman: '音译',
  }
  const tones: Record<TextTone, string> = {
    white: '原色',
    primary: '主色',
    secondary: '辅色',
    highlight: '点缀',
  }
</script>

<template>
  <div class="text-colors">
    <ColorStylePicker v-model="selection.style" :variants="variants" :target="group" />
    <div
      v-for="role in TEXT_GROUPS[group]"
      :key="role"
      class="text-row"
      :class="{ 'start-group': role === 'duet' || role === 'translation' }"
    >
      <span :style="{ color: palette[selection.tones[role] ?? 'white'] }">{{ labels[role] }}</span>
      <SegmentedControl
        class="tone-options"
        :value="selection.tones[role] ?? 'white'"
        :aria-label="labels[role] + '颜色'"
        role="group"
        slide
      >
        <button
          v-for="tone in TEXT_TONES"
          :key="tone"
          type="button"
          :aria-pressed="selection.tones[role] === tone"
          @click="selection.tones[role] = tone"
        >
          <i aria-hidden="true" :style="{ backgroundColor: palette[tone] }" />
          {{ tones[tone] }}
        </button>
      </SegmentedControl>
    </div>
    <p v-if="group === 'lyricColors'">
      已唱行和未唱行的翻译跟随原文。当前行的翻译、对唱第二声部和副歌词（和声）可单独配色。
    </p>
  </div>
</template>

<style scoped lang="scss">
  .text-colors {
    container-type: inline-size;
    display: grid;
    gap: 8px;
    padding: 0 14px 15px;
  }
  .text-row {
    display: grid;
    grid-template-columns: 3.9rem minmax(0, 1fr);
    align-items: center;
    font-size: 0.76rem;
    &.start-group {
      padding-top: 8px;
      border-top: 1px solid rgb(255 255 255 / 0.075);
    }
  }
  .text-colors p {
    margin: 0;
    font-size: 0.68rem;
    line-height: 1.55;
    color: var(--text-muted);
  }
  .tone-options {
    padding: 2px;
    border-radius: calc(11px * var(--player-control-scale, 1));
    background: rgb(0 0 0 / 0.14);
    i {
      width: 8px;
      height: 8px;
      border-radius: var(--player-button-radius, 50%);
    }
  }
  .text-row .tone-options button {
    min-height: 36px;
    padding-inline: 1px;
    font-size: 0.72rem;
  }
  @container (max-width: 17rem) {
    .text-row .tone-options button {
      flex-direction: column;
      min-height: 44px;
      gap: 3px;
    }
  }
</style>
