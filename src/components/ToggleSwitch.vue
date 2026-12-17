<script setup lang="ts">
  defineProps<{
    modelValue: boolean
    ariaLabel?: string
  }>()
  defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>

<template>
  <label class="toggle-switch">
    <input
      type="checkbox"
      :checked="modelValue"
      :aria-label="ariaLabel"
      @change="$emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
    <i />
  </label>
</template>

<style scoped lang="scss">
  .toggle-switch {
    position: relative;
    cursor: pointer;
    flex-shrink: 0;
    display: inline-flex;
  }

  .toggle-switch input {
    position: absolute;
    inset: 0;
    z-index: 1;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }

  .toggle-switch i {
    position: relative;
    width: 42px;
    height: 24px;
    flex: 0 0 auto;
    border-radius: calc(12px * var(--player-control-scale, 1));
    background: rgba(255, 255, 255, 0.16);

    &::after {
      position: absolute;
      top: 3px;
      left: 3px;
      width: 18px;
      height: 18px;
      border-radius: var(--player-button-radius, 50%);
      background: #fff;
      content: '';
    }
  }

  .toggle-switch input:checked + i {
    background: color-mix(in srgb, var(--accent) 64%, rgba(255, 255, 255, 0.18));
  }

  .toggle-switch input:focus-visible + i {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  .toggle-switch input:checked + i::after {
    transform: translateX(18px);
  }

  @media (prefers-reduced-motion: no-preference) {
    .toggle-switch i {
      transition: background-color 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .toggle-switch i::after {
      transform-origin: left center;
      transition: transform 320ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    .toggle-switch input:checked + i::after {
      transform-origin: right center;
    }
    .toggle-switch:active i::after {
      transform: scaleX(1.16);
      transition-duration: 100ms;
    }
    .toggle-switch:active input:checked + i::after {
      transform: translateX(18px) scaleX(1.16);
    }
  }
</style>
