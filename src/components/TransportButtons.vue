<script setup lang="ts">
  import { Pause, Play, SkipBack, SkipForward } from '@lucide/vue'

  const props = withDefaults(
    defineProps<{
      variant?: 'bar' | 'page' | 'mini' | 'vertical'
      isPlaying: boolean
      onToggle: () => void
      onPrevious: () => void
      onNext: () => void
    }>(),
    {
      variant: 'bar',
    },
  )

  const iconSize = () => {
    if (props.variant === 'page') return 28
    if (props.variant === 'mini') return 19
    return 21
  }

  const playIconSize = () => {
    if (props.variant === 'page') return 30
    if (props.variant === 'mini') return 19
    return 22
  }
</script>

<template>
  <div :class="[variant === 'mini' ? 'mini-buttons' : 'transport-buttons', `is-${variant}`]">
    <button class="control-button" aria-label="上一首" @click="onPrevious">
      <SkipBack :size="iconSize()" fill="currentColor" />
    </button>
    <button
      :class="variant === 'mini' ? 'mini-play' : 'play-button'"
      :aria-label="isPlaying ? '暂停' : '播放'"
      @click="onToggle"
    >
      <Pause v-if="isPlaying" :size="playIconSize()" fill="currentColor" />
      <Play v-else :size="playIconSize()" fill="currentColor" />
    </button>
    <button class="control-button" aria-label="下一首" @click="onNext">
      <SkipForward :size="iconSize()" fill="currentColor" />
    </button>
  </div>
</template>

<style scoped lang="scss">
  @use '../styles/player-buttons' as buttons;

  .transport-buttons,
  .mini-buttons {
    @include buttons.group(transport);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
  }

  .mini-buttons {
    gap: 2px;
  }

  .control-button,
  .play-button,
  .mini-play {
    display: grid;
    place-items: center;
    border: 0;
    cursor: pointer;
    transition:
      color 160ms ease,
      transform 160ms ease,
      background-color 160ms ease;

    @media (hover: hover) {
      &:hover {
        transform: scale(1.06);
      }
    }
    &:active {
      transform: scale(0.94);
    }

    &:focus-visible {
      outline: 2px solid var(--button-hover);
      outline-offset: 3px;
    }
  }

  :not(.classic-buttons) > .control-button,
  :not(.classic-buttons) > .mini-play {
    @include buttons.icon-button;
  }

  .classic-buttons {
    --button-hover: var(--accent);
    --button-normal: rgb(255 255 255 / 0.88);
    --button-ink: rgb(18 18 20 / 0.86);
    .control-button,
    .mini-play {
      background: transparent;
      color: white;
    }
    .control-button {
      color: rgb(255 255 255 / 0.66);
      opacity: 0.78;
      transition:
        opacity 160ms ease,
        transform 160ms ease,
        background-color 160ms ease;
      &:hover,
      &:focus-visible,
      &:active {
        opacity: 1;
      }
    }
    &.is-page {
      --button-normal: rgb(255 255 255 / 0.92);

      .control-button {
        color: rgb(255 255 255 / 0.84);
        opacity: 1;
        &:hover,
        &:focus-visible,
        &:active {
          color: white;
        }
      }
    }
    &.is-vertical {
      --button-normal: rgb(255 255 255 / 0.9);
      --button-ink: rgb(18 18 20 / 0.9);
      .control-button {
        color: rgb(255 255 255 / 0.7);
        &:hover,
        &:focus-visible,
        &:active {
          color: rgb(255 255 255 / 0.94);
          background-color: rgb(255 255 255 / 0.09);
        }
      }
    }
    .play-button:is(:hover, :focus-visible, :active) {
      background-color: rgb(255 255 255 / 0.94);
    }
    &.is-vertical .play-button:is(:hover, :focus-visible, :active) {
      background-color: white;
    }
  }

  .control-button {
    width: 34px;
    height: 32px;
    border-radius: var(--player-button-radius, 50%);
  }

  .play-button {
    @include buttons.play-normal;
    width: 38px;
    height: 38px;
    border-radius: var(--player-button-radius, 50%);
    box-shadow: inset 0 1px rgba(255, 255, 255, 0.38);

    @media (hover: hover) {
      &:hover {
        @include buttons.play-hover;
      }
    }
    &:focus-visible,
    &:active {
      @include buttons.play-hover;
    }
  }

  .mini-play {
    width: 36px;
    height: 36px;
    border-radius: var(--player-button-radius, 50%);
  }

  .transport-buttons.is-bar {
    gap: 10px;
  }

  .transport-buttons.is-page {
    order: 2;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    justify-items: center;
    width: var(--mobile-button-row, 100%);
    gap: 0;
  }

  .transport-buttons.is-page .play-button {
    width: clamp(56px, 7.5svh, 64px);
    height: auto;
    aspect-ratio: 1;
    box-shadow: none;
  }

  .transport-buttons.is-page .control-button {
    width: 48px;
    height: 48px;
  }

  .transport-buttons.is-vertical {
    flex-direction: column;
    gap: 8px;
    padding: 6px 0;
  }

  .transport-buttons.is-vertical .control-button {
    width: 38px;
    height: 38px;
  }

  .transport-buttons.is-vertical .play-button {
    width: 46px;
    height: 46px;
    box-shadow:
      0 8px 22px rgba(0, 0, 0, 0.2),
      inset 0 1px rgba(255, 255, 255, 0.45);

    &:focus-visible {
      outline-offset: 4px;
    }
  }
</style>
