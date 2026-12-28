import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import ActionMenu from '../src/ActionMenu.vue'
let dispose = () => {}
afterEach(() => { dispose(); document.body.innerHTML = '' })
it('supports keyboard navigation, disabled actions, Escape, Tab, outside focus/click and exact-once selection', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const action = vi.fn()
  const app = createApp({ render: () => h(ActionMenu, { label: 'Chat actions', items: [{ label: 'Unavailable', disabled: true, action }, { label: 'Rename', action }, { label: 'Delete', action }] }) })
  app.mount(host); dispose = () => app.unmount()
  const trigger = host.querySelector('button')!
  const key = async (target: Element, value: string) => { target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })); await nextTick() }
  await key(trigger, 'ArrowDown')
  expect(document.activeElement?.textContent).toBe('Rename')
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await key(document.activeElement!, 'End'); expect(document.activeElement?.textContent).toBe('Delete')
  await key(document.activeElement!, 'ArrowDown'); expect(document.activeElement?.textContent).toBe('Rename')
  await key(document.activeElement!, 'ArrowUp'); expect(document.activeElement?.textContent).toBe('Delete')
  await key(document.activeElement!, 'Home'); expect(document.activeElement?.textContent).toBe('Rename')
  await key(document.activeElement!, 'Escape'); expect(document.activeElement).toBe(trigger)
  expect(document.querySelector('[role="menu"]')).toBeNull()
  await key(trigger, 'ArrowUp'); expect(document.activeElement?.textContent).toBe('Delete')
  await key(document.activeElement!, 'Tab'); expect(document.querySelector('[role="menu"]')).toBeNull()
  trigger.click(); await nextTick(); await nextTick()
  ;(document.activeElement as HTMLButtonElement).click(); await nextTick()
  expect(action).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(trigger)
  trigger.click(); await nextTick()
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); await nextTick()
  expect(document.querySelector('[role="menu"]')).toBeNull()
  trigger.click(); await nextTick(); await nextTick()
  const outside = document.createElement('button'); document.body.append(outside); outside.focus(); await nextTick()
  expect(document.querySelector('[role="menu"]')).toBeNull(); expect(document.activeElement).toBe(outside)
})
