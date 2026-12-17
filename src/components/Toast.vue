<script setup lang="ts">
  import { usePlayerCorners } from '../composables/usePlayerCorners'

  const corners = usePlayerCorners()

  defineProps<{
    message: string
    messageId?: number
    type?: 'success' | 'error' | 'info'
    position?: 'top' | 'bottom'
  }>()

  defineEmits<{ dismiss: [] }>()
</script>

<template>
  <Teleport to="body">
    <Transition
      name="toast-fade"
      mode="out-in"
      appear
      @before-leave="(el) => el.setAttribute('inert', '')"
    >
      <div
        v-if="message"
        :key="messageId ?? message"
        class="app-toast"
        :style="corners"
        :class="[type || 'info', position || 'top']"
        :role="type === 'error' ? 'alert' : 'status'"
        :aria-live="type === 'error' ? 'assertive' : 'polite'"
        tabindex="0"
        @click="$emit('dismiss')"
        @keydown.enter.prevent="$emit('dismiss')"
        @keydown.space.prevent="$emit('dismiss')"
      >
        {{ message }}
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped lang="scss">
  .app-toast {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    z-index: 100;
    max-width: min(520px, calc(100vw - 44px));
    padding: 10px 15px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: var(--player-card-radius, 15px);
    corner-shape: squircle;
    backdrop-filter: blur(34px) saturate(150%);
    color: rgba(255, 255, 255, 0.86);
    font-size: 0.76rem;
    font-weight: 520;
    line-height: 1.35;
    text-align: center;
    cursor: pointer;
    box-shadow:
      0 14px 44px rgba(0, 0, 0, 0.22),
      inset 0 1px rgba(255, 255, 255, 0.08);
  }

  .app-toast:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  .app-toast.top {
    top: 68px;
    --toast-offset: -14px;
  }

  .app-toast.bottom {
    bottom: 24px;
    --toast-offset: 14px;
  }

  .app-toast.success {
    background: rgba(129, 216, 208, 0.2);
    color: #fff;
  }

  .app-toast.error {
    background: rgba(255, 139, 139, 0.18);
    color: #ffd0d0;
  }

  .app-toast.info {
    background: rgba(42, 42, 46, 0.46);
  }

  .toast-fade-enter-active {
    transition:
      opacity 240ms cubic-bezier(0.22, 1, 0.36, 1),
      transform 320ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  .toast-fade-leave-active {
    pointer-events: none;
    transition:
      opacity 180ms ease-in,
      transform 180ms ease-in;
  }

  .toast-fade-enter-from,
  .toast-fade-leave-to {
    opacity: 0;
    transform: translate(-50%, var(--toast-offset)) scale(0.97);
  }

  .toast-fade-enter-to,
  .toast-fade-leave-from {
    opacity: 1;
    transform: translateX(-50%) scale(1);
  }
</style>
