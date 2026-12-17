<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import Collapse from './Collapse.vue'
  import SegmentedControl from './SegmentedControl.vue'
  import SettingRange from './SettingRange.vue'
  import SettingToggleRow from './SettingToggleRow.vue'
  import type { SleepBoundary } from '../core/types'

  interface Props {
    minutes: number
    boundary?: SleepBoundary | null
    remaining: number
    formatRemaining: (value: number) => string
  }
  const props = defineProps<Props>()
  const emit = defineEmits<{
    change: [value: number]
    cancel: []
    boundaryChange: [mode: SleepBoundary | null]
  }>()

  const minMinutes = 5
  const maxMinutes = 90
  const ticks = [minMinutes, 15, 30, 45, 60, maxMinutes]
  const modes = [
    { id: null, label: '到点即停' },
    { id: 'track', label: '听完本曲' },
    { id: 'album', label: '听完本专辑' },
  ] as const
  const enabled = computed(() => props.minutes > 0 || !!props.boundary)
  const availableModes = computed(() => (props.minutes ? modes : modes.slice(1)))
  const draftMinutes = ref<number | null>(null)
  const selectedMinutes = computed(() => draftMinutes.value ?? (props.minutes || minMinutes))
  watch(
    () => props.minutes,
    () => {
      draftMinutes.value = null
    },
  )

  function commitMinutes(value: number) {
    draftMinutes.value = null
    emit('change', value)
  }
</script>

<template>
  <div class="setting-group sleep-setting">
    <SettingToggleRow
      label="定时关闭"
      :model-value="enabled"
      :description="minutes ? formatRemaining(remaining) : undefined"
      @update:model-value="$event ? emit('change', minMinutes) : emit('cancel')"
    />
    <Collapse :expanded="enabled" unmount-on-hide>
      <Collapse :expanded="minutes > 0" unmount-on-hide>
        <div class="sleep-duration">
          <span>时长</span><span>{{ selectedMinutes }} 分钟</span>
        </div>
        <SettingRange
          class="sleep-range"
          :model-value="selectedMinutes"
          :min="minMinutes"
          :max="maxMinutes"
          :step="5"
          aria-label="定时关闭时长"
          :aria-value-text="`${selectedMinutes} 分钟`"
          @update:model-value="draftMinutes = $event"
          @change="commitMinutes"
        />
        <div class="sleep-ticks" aria-hidden="true">
          <span
            v-for="mark in ticks"
            :key="mark"
            :class="{ active: selectedMinutes === mark }"
            :style="{
              '--tick-position': `${((mark - minMinutes) / (maxMinutes - minMinutes)) * 100}%`,
            }"
            >{{ mark }}</span
          >
        </div>
      </Collapse>
      <SegmentedControl
        class="sleep-modes"
        :value="boundary ?? 'none'"
        slide
        role="group"
        aria-label="停止方式"
      >
        <button
          v-for="option in availableModes"
          :key="option.id ?? 'none'"
          type="button"
          :aria-pressed="(boundary ?? null) === option.id"
          @click="emit('boundaryChange', option.id)"
        >
          {{ option.label }}
        </button>
      </SegmentedControl>
      <Collapse :expanded="!!boundary" unmount-on-hide>
        <div class="sleep-policy">
          <p class="sleep-hint">
            {{ minutes ? '倒计时结束后，' : ''
            }}{{
              boundary === 'album'
                ? '按队列顺序听完连续的同专辑曲目后停止。'
                : '听完当前歌曲后停止。'
            }}
          </p>
          <button
            type="button"
            class="countdown-action"
            @click="emit('change', minutes ? 0 : minMinutes)"
          >
            {{ minutes ? '取消倒计时' : '添加倒计时' }}
          </button>
        </div>
      </Collapse>
    </Collapse>
  </div>
</template>

<style scoped lang="scss">
  .sleep-modes {
    margin-top: 12px;
    padding: 3px;
    border-radius: calc(12px * var(--player-control-scale, 1));
    background: rgba(255, 255, 255, 0.06);
  }
  .sleep-policy {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 8px 0 0;
  }
  .sleep-hint {
    margin: 0;
    color: var(--text-subtle);
    font-size: 0.66rem;
  }
  .countdown-action {
    flex-shrink: 0;
    padding: 6px 8px;
    border: 0;
    border-radius: calc(8px * var(--player-control-scale, 1));
    color: var(--text);
    background: rgba(var(--accent-rgb), 0.12);
    font: inherit;
    font-size: 0.68rem;
    cursor: pointer;
  }
  .setting-group {
    padding: 15px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.075);
  }
  .sleep-duration {
    display: flex;
    justify-content: space-between;
    margin-top: 12px;
    color: var(--text-muted);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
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
