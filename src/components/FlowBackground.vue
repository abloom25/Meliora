<script setup lang="ts">
  import { useFlowBackground, type FlowOptions } from '../platform/web/useFlowBackground'

  const props = defineProps<FlowOptions>()
  const { ready, unavailable } = useFlowBackground(props)
  defineExpose({ ready, unavailable })
</script>

<template>
  <canvas ref="canvas" class="flow-background" :class="{ ready }" aria-hidden="true" />
</template>

<style scoped lang="scss">
  .flow-background {
    position: fixed;
    inset: 0;
    z-index: -2;
    width: 100%;
    height: 100%;
    pointer-events: none;
    opacity: 0;
    &.ready {
      opacity: 1;
    }
    @media (prefers-reduced-motion: no-preference) {
      transition: opacity 720ms cubic-bezier(0.16, 1, 0.3, 1);
    }
  }
</style>
