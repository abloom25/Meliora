<script setup lang="ts">
  import { ChevronDown, ListMusic, Pause, Play, Settings } from '@lucide/vue'
  import { storeToRefs } from 'pinia'
  import { computed, ref } from 'vue'
  import {
    BUTTON_GROUPS,
    BUTTON_TONES,
    resolveButtonColors,
    type ButtonGroup,
    type ButtonTone,
  } from '../core/theme/buttons'
  import { controlPalette, type ThemeVariants } from '../core/theme/palette'
  import { usePlayerStore } from '../stores/player'
  import Collapse from './Collapse.vue'
  import ColorStylePicker from './ColorStylePicker.vue'
  import SegmentedControl from './SegmentedControl.vue'

  const props = defineProps<{ variants: ThemeVariants }>()
  const { settings } = storeToRefs(usePlayerStore())
  const expanded = ref<ButtonGroup | null>(null)
  const groups = {
    transport: { label: '播放控制', icon: Play },
    actions: { label: '曲库与歌词', icon: ListMusic },
    navigation: { label: '顶部工具', icon: Settings },
  }
  const states = [
    { key: 'normal', label: '常态' },
    { key: 'hover', label: '悬停' },
  ] as const
  const tones: Record<ButtonTone, string> = {
    auto: '自动',
    white: '白色',
    primary: '主色',
    secondary: '辅色',
    highlight: '点缀',
  }
  const theme = computed(() => props.variants[settings.value.themeStyle])
  const palette = computed(() => controlPalette(theme.value, settings.value.themeStyle))
  const automatic = computed(() => resolveButtonColors(theme.value, settings.value.themeStyle))
  const pairs = computed(() =>
    resolveButtonColors(theme.value, settings.value.themeStyle, settings.value.buttonColors),
  )
</script>

<template>
  <div class="button-colors">
    <ColorStylePicker v-model="settings.themeStyle" :variants="variants" target="buttons" />
    <div class="group-grid group-heading" aria-hidden="true">
      <span>按钮分组</span>
      <span>常态</span>
      <span>悬停</span>
      <span>启用</span>
    </div>
    <Collapse
      v-for="group in BUTTON_GROUPS"
      :key="group"
      class="button-group"
      :expanded="expanded === group"
      unmount-on-hide
    >
      <template #trigger>
        <button
          type="button"
          class="group-grid group-row"
          :aria-label="'调整' + groups[group].label + '配色'"
          :aria-expanded="expanded === group"
          :style="{ '--button-normal': pairs[group].normal, '--button-hover': pairs[group].hover }"
          @click="expanded = expanded === group ? null : group"
        >
          <span>{{ groups[group].label }}</span>
          <span
            v-for="state in ['normal', 'hover', 'selected']"
            :key="state"
            aria-hidden="true"
            class="sample"
            :class="[state, group === 'transport' ? 'play' : 'icon', group]"
          >
            <component
              :is="group === 'transport' && state === 'selected' ? Pause : groups[group].icon"
              :size="group === 'transport' ? 13 : 16"
              :fill="group === 'transport' ? 'currentColor' : 'none'"
            />
          </span>
          <ChevronDown class="chevron" :size="15" aria-hidden="true" />
        </button>
      </template>
      <div class="tone-picker">
        <div v-for="state in states" :key="state.key" class="tone-row">
          <span>{{ state.label }}</span>
          <SegmentedControl
            class="tone-options"
            :value="settings.buttonColors[group][state.key]"
            :aria-label="groups[group].label + state.label + '颜色'"
            role="group"
            slide
          >
            <button
              v-for="tone in BUTTON_TONES"
              :key="tone"
              type="button"
              :aria-pressed="settings.buttonColors[group][state.key] === tone"
              @click="settings.buttonColors[group][state.key] = tone"
            >
              <i
                aria-hidden="true"
                :style="{
                  backgroundColor: tone === 'auto' ? automatic[group][state.key] : palette[tone],
                }"
              />
              {{ tones[tone] }}
            </button>
          </SegmentedControl>
        </div>
      </div>
    </Collapse>
    <p>展开分组可单独调色，触屏按下时使用悬停色。</p>
  </div>
</template>

<style scoped lang="scss">
  @use '../styles/player-buttons' as buttons;

  .button-colors {
    padding: 2px 14px 14px;
    container-type: inline-size;
  }
  .group-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) repeat(3, clamp(36px, 15%, 56px)) 18px;
    place-items: center;
    padding: 0 2px;
    > :first-child {
      justify-self: start;
    }
  }
  .group-heading {
    margin: 15px 0 5px;
    color: var(--text-muted);
    font-size: 0.68rem;
  }
  .button-group + .button-group {
    border-top: 1px solid rgb(255 255 255 / 0.075);
  }
  .group-row {
    width: 100%;
    min-height: 46px;
    border: 0;
    color: var(--text);
    background: transparent;
    font: inherit;
    font-size: 0.8rem;
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
      border-radius: calc(9px * var(--player-control-scale, 1));
    }
    .chevron {
      color: var(--text-muted);
    }
    &[aria-expanded='true'] .chevron {
      transform: rotate(180deg);
    }
  }
  .sample {
    display: grid;
    place-items: center;
    width: 27px;
    height: 27px;
    border-radius: var(--player-button-radius, 50%);
    &.icon {
      @include buttons.icon-normal;
      &.hover {
        @include buttons.icon-hover;
      }
      &.navigation.selected {
        @include buttons.icon-selected;
      }
      &.actions.selected {
        @include buttons.icon-selected(actions);
      }
    }
    &.play {
      @include buttons.play-normal;
      &.hover {
        @include buttons.play-hover;
      }
    }
  }
  .tone-picker {
    display: grid;
    gap: 6px;
    padding: 3px 0 12px;
  }
  .tone-row {
    display: grid;
    grid-template-columns: 2.5rem minmax(0, 1fr);
    align-items: center;
    color: var(--text-muted);
    font-size: 0.72rem;
  }
  .tone-options {
    padding: 2px;
    background: rgb(0 0 0 / 0.14);
    border-radius: calc(11px * var(--player-control-scale, 1));
    i {
      width: 8px;
      height: 8px;
      border-radius: var(--player-button-radius, 50%);
    }
  }
  .tone-row .tone-options button {
    padding-inline: 1px;
    font-size: 0.72rem;
    min-height: 36px;
  }
  @container (max-width: 20rem) {
    .tone-row .tone-options button {
      flex-direction: column;
      min-height: 44px;
      gap: 3px;
    }
  }
  .button-colors p {
    margin: 6px 0 0;
    font-size: 0.68rem;
    line-height: 1.55;
    color: var(--text-muted);
  }
  @media (prefers-reduced-motion: no-preference) {
    .chevron {
      transition: transform 220ms ease;
    }
    .sample {
      transition:
        background-color 180ms ease,
        color 180ms ease;
    }
  }
</style>
