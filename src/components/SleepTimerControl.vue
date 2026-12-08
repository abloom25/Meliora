<script setup lang="ts">
  import SettingRange from './SettingRange.vue'
  import type { SleepBoundary } from '../core/types'

  interface Props {
    minutes: number
    boundary?: SleepBoundary | null
    remaining: number
    displayMinutes: number
    progress: number
    options: readonly number[]
    formatRemaining: (value: number) => string
  }
  defineProps<Props>()
  const emit = defineEmits<{
    input: [value: number]
    change: [value: number]
    boundaryChange: [mode: SleepBoundary | null]
  }>()

  // 定时关闭的最大分钟数,滑块上限与刻度定位共用
  const SLEEP_TIMER_MAX_MINUTES = 90
</script>

<template>
  <div class="setting-group sleep-setting">
    <label>
      <span><strong>定时关闭</strong></span>
      <strong>{{
        boundary === 'track'
          ? '本曲结束'
          : boundary === 'album'
            ? '专辑结束'
            : minutes
              ? formatRemaining(remaining)
              : '关闭'
      }}</strong>
    </label>
    <SettingRange
      class="sleep-range"
      :model-value="displayMinutes"
      :min="0"
      :max="SLEEP_TIMER_MAX_MINUTES"
      :step="1"
      aria-label="定时关闭"
      :aria-value-text="displayMinutes ? `${Math.round(displayMinutes)} 分钟` : '关闭'"
      @update:model-value="emit('input', $event)"
      @change="emit('change', $event)"
    />
    <div class="sleep-ticks" aria-hidden="true">
      <span
        v-for="mark in options"
        :key="mark"
        :class="{ active: !boundary && minutes === mark }"
        :style="{ '--tick-position': `${(mark / SLEEP_TIMER_MAX_MINUTES) * 100}%` }"
      >
        {{ mark || '关' }}
      </span>
    </div>
    <div class="boundary-options" role="group" aria-label="按播放进度停止">
      <button
        type="button"
        :aria-pressed="boundary === 'track'"
        @click="emit('boundaryChange', boundary === 'track' ? null : 'track')"
      >
        听完本曲
      </button>
      <button
        type="button"
        :aria-pressed="boundary === 'album'"
        @click="emit('boundaryChange', boundary === 'album' ? null : 'album')"
      >
        听完本专辑
      </button>
    </div>
    <p v-if="boundary === 'album'" class="album-hint">按队列顺序听完连续的同专辑曲目后停止。</p>
  </div>
</template>

<style scoped lang="scss">
  .album-hint {
    margin: 8px 0 0;
    font-size: 0.7rem;
    color: var(--text-subtle);
  }
  .boundary-options {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }
  .boundary-options button {
    padding: 6px 10px;
    border: 1px solid currentColor;
    border-radius: 8px;
    color: var(--text-muted);
    background: transparent;
    font: inherit;
    font-size: 0.78rem;
  }
  .boundary-options button[aria-pressed='true'] {
    color: var(--text);
    background: rgba(255, 255, 255, 0.12);
  }
  .setting-group {
    padding: 15px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.075);
  }
  .setting-group label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
  }
  .setting-group label > span {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 7px;
  }
  .setting-group strong {
    color: #fff;
    font-size: 0.8rem;
    font-weight: 560;
  }
  .sleep-setting label {
    margin-bottom: 13px;
  }
  .sleep-range {
    margin-top: 0;
  }
  .sleep-ticks {
    position: relative;
    height: 15px;
    margin-top: 10px;
    color: rgba(255, 255, 255, 0.38);
    font-size: 0.62rem;
    font-weight: 560;
    font-variant-numeric: tabular-nums;
  }
  .sleep-ticks span {
    position: absolute;
    left: var(--tick-position);
    min-width: 24px;
    text-align: center;
    transform: translateX(-50%);
    transition: color 0.18s ease;
  }
  .sleep-ticks span:first-child {
    min-width: auto;
    text-align: left;
    transform: none;
  }
  .sleep-ticks span:last-child {
    min-width: auto;
    text-align: right;
    transform: translateX(-100%);
  }
  .sleep-ticks span.active {
    color: rgba(255, 255, 255, 0.9);
  }
</style>
