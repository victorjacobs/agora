import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import SlashCommands from '../src/SlashCommands.vue'

let cleanup = () => {}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

it('anchors outside a clipped footer and follows nested scroll and visual viewport changes without reloading', async () => {
  const viewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 390, height: 600 })
  vi.stubGlobal('visualViewport', viewport)
  const removeWindowListener = vi.spyOn(window, 'removeEventListener')
  const removeViewportListener = vi.spyOn(viewport, 'removeEventListener')
  const disconnect = vi.fn()
  let resize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  const form = document.createElement('form')
  document.body.append(form)
  let top = 482
  vi.spyOn(form, 'getBoundingClientRect').mockImplementation(() => ({ x: 16, y: top, left: 16, top, right: 374, bottom: top + 110, width: 358, height: 110, toJSON() {} }))
  const load = vi.fn().mockResolvedValue([{ name: '/help', description: 'Help' }, { name: '/model', description: 'Model' }])
  const props = reactive({ draft: '/', scope: 'a', connected: true, load })
  let picker!: InstanceType<typeof SlashCommands>
  const select = vi.fn()
  const app = createApp({ render: () => h(SlashCommands, { ...props, ref: (value: unknown) => { picker = value as typeof picker }, onSelect: select }) })
  app.mount(form)
  cleanup = () => app.unmount()
  await vi.waitFor(() => expect(form.querySelectorAll('[role=option]')).toHaveLength(2))
  const menu = form.querySelector<HTMLElement>('.slash-picker')!
  expect(menu.style.position).toBe('fixed')
  expect(menu.style.left).toBe('16px')
  const initialBottom = parseFloat(menu.style.bottom)
  top = 400
  form.dispatchEvent(new Event('scroll'))
  await nextTick()
  expect(parseFloat(menu.style.bottom)).toBe(initialBottom + 82)
  top = 380
  resize()
  await nextTick()
  expect(parseFloat(menu.style.bottom)).toBe(initialBottom + 102)
  viewport.height = 250
  viewport.offsetTop = 20
  viewport.dispatchEvent(new Event('resize'))
  await nextTick()
  expect(parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(234)
  expect(load).toHaveBeenCalledTimes(1)
  picker.keydown(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))
  expect(picker.activeId).toBe('slash-option-1')
  picker.keydown(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }))
  expect(select).toHaveBeenCalledWith('/model ')
  props.draft = ''
  await nextTick()
  viewport.dispatchEvent(new Event('resize'))
  expect(form.querySelector('.slash-picker')).toBeNull()
  expect(disconnect).toHaveBeenCalledOnce()
  expect(removeWindowListener).toHaveBeenCalledWith('resize', expect.any(Function))
  expect(removeWindowListener).toHaveBeenCalledWith('scroll', expect.any(Function), true)
  expect(removeViewportListener).toHaveBeenCalledWith('resize', expect.any(Function))
  expect(removeViewportListener).toHaveBeenCalledWith('scroll', expect.any(Function))
})
