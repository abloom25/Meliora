<script setup lang="ts">
  const props = defineProps<{ expanded: boolean; unmountOnHide?: boolean }>()
  const emit = defineEmits<{ 'update:expanded': [value: boolean] }>()

  function toggle() {
    emit('update:expanded', !props.expanded)
  }
</script>

<template>
  <div class="collapse">
    <slot name="trigger" :toggle="toggle" :expanded="expanded" />
    <Transition
      name="collapse-size"
      @before-enter="(el) => el.removeAttribute('inert')"
      @before-leave="(el) => el.setAttribute('inert', '')"
    >
      <div v-if="expanded || !unmountOnHide" class="collapse-wrapper" :class="{ expanded }">
        <div class="collapse-body" :inert="expanded ? undefined : true">
          <slot />
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped lang="scss">
  .collapse-wrapper {
    --collapse-opacity: 0;
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows 0.3s cubic-bezier(0.16, 1, 0.3, 1);

    &.expanded {
      --collapse-opacity: 1;
      grid-template-rows: 1fr;
    }
    &.collapse-size-enter-from,
    &.collapse-size-leave-to {
      --collapse-opacity: 0;
      grid-template-rows: 0fr;
    }
  }

  .collapse-body {
    min-height: 0;
    overflow: hidden;
    opacity: var(--collapse-opacity);
    transition: opacity 0.25s cubic-bezier(0.16, 1, 0.3, 1) 0.05s;
  }
  @media (prefers-reduced-motion: reduce) {
    .collapse-wrapper,
    .collapse-body {
      transition: none;
    }
  }
</style>
