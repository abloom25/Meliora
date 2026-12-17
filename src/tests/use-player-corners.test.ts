import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { sanitizeCornerRadii } from '../core/theme/corners'
import { providePlayerCorners } from '../composables/usePlayerCorners'
import Dropdown from '../components/Dropdown.vue'
import Toast from '../components/Toast.vue'

describe('player corner inheritance', () => {
  it('updates teleported controls and clears overrides after resetting settings', async () => {
    const radii = ref(sanitizeCornerRadii({ button: 0, panel: 0, card: 0 }))
    const wrapper = mount(
      defineComponent({
        setup() {
          providePlayerCorners(() => radii.value)
          return () => [
            h(Toast, { message: '提示' }),
            h(
              Dropdown,
              { teleport: true },
              {
                trigger: ({ toggle }: { toggle: () => void }) =>
                  h('button', { onClick: toggle }, '菜单'),
                default: () => h('button', '选项'),
              },
            ),
          ]
        },
      }),
    )
    try {
      await wrapper.get('button').trigger('click')
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!.style
      const toast = document.querySelector<HTMLElement>('.app-toast')!.style
      expect(menu.getPropertyValue('--player-control-scale')).toBe('0')
      expect(menu.getPropertyValue('--player-panel-radius')).toBe('0px')
      expect(toast.getPropertyValue('--player-card-radius')).toBe('0px')
      radii.value.button = 25
      radii.value.card = 6
      await nextTick()
      expect(menu.getPropertyValue('--player-control-scale')).toBe('0.5')
      expect(toast.getPropertyValue('--player-card-radius')).toBe('6px')
      radii.value = sanitizeCornerRadii()
      await nextTick()
      expect(menu.getPropertyValue('--player-panel-radius')).toBe('')
      expect(toast.getPropertyValue('--player-card-radius')).toBe('')
    } finally {
      wrapper.unmount()
    }
  })
})
