<script setup lang="ts">
  defineProps<{ label: string }>()
</script>

<template>
  <div class="settings-loading" role="status" :aria-label="label">
    <span v-for="row in 3" :key="row" aria-hidden="true" />
  </div>
</template>

<style scoped lang="scss">
  .settings-loading {
    display: grid;
    gap: 16px;
    padding: 10px 14px 20px;
  }
  .settings-loading span {
    height: 34px;
    border-radius: var(--player-card-radius, 8px);
    background: rgba(255, 255, 255, 0.07);
    animation: settings-pulse 1.4s ease-in-out infinite alternate;
  }
  @keyframes settings-pulse {
    to {
      opacity: 0.4;
    }
  }
  @media (max-width: 720px) {
    .settings-loading {
      padding: 8px 12px 16px;
    }
  }
  @media (max-width: 360px), (max-height: 700px) and (max-width: 720px) {
    .settings-loading {
      gap: 12px;
      padding: 6px 10px 14px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .settings-loading span {
      animation: none;
    }
  }
</style>
