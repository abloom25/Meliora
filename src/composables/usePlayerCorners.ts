import { computed, inject, provide, type ComputedRef, type InjectionKey } from 'vue'
import { cornerVariables, type CornerRadii } from '../core/theme/corners'

// Teleport 保留 Vue 的组件关系，但移到 body 后不再继承播放器的 CSS 变量。
const playerCorners: InjectionKey<ComputedRef<ReturnType<typeof cornerVariables>>> =
  Symbol('playerCorners')

export function providePlayerCorners(read: () => CornerRadii) {
  const style = computed(() => cornerVariables(read()))
  provide(playerCorners, style)
  return style
}

export function usePlayerCorners() {
  return inject(playerCorners, null)
}
