import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import ChatSurface from '../src/ChatSurface.vue'
import { ChatClient, initialState } from '../src/hermes/chat'

let cleanup = () => {}
const observers: { callback: ResizeObserverCallback; elements: Element[] }[] = []
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  vi.stubGlobal('ResizeObserver', class {
    entry = { callback: (() => {}) as ResizeObserverCallback, elements: [] as Element[] }
    constructor(callback: ResizeObserverCallback) { this.entry.callback = callback; observers.push(this.entry) }
    observe(element: Element) { this.entry.elements.push(element) }
    disconnect() { this.entry.elements = [] }
  })
})
afterEach(() => { cleanup(); document.body.innerHTML = ''; observers.length = 0; vi.unstubAllGlobals() })
async function settle() { await nextTick(); await nextTick() }
function mount(inlineReply = false, mobile = false) {
  const state = reactive(initialState())
  Object.assign(state, { connection: 'ready', selected: 'fictional', runtime: 'runtime', hasOlder: true, messages: [
    { key: 'ask', role: 'user', text: 'A fictional question' },
    { key: 'reply', role: 'assistant', text: 'A fictional answer' },
  ] })
  const chat = new ChatClient(state), host = document.createElement('div')
  document.body.append(host)
  const following: boolean[] = []
  const app = createApp(() => h(ChatSurface, { state, chat, mobile, inlineReply, onFollowing: value => following.push(value) }))
  app.mount(host)
  const element = host.querySelector<HTMLElement>(inlineReply && !mobile ? '.chat-scroll' : '.transcript')!
  let height = 1000, client = 400
  Object.defineProperties(element, { scrollHeight: { get: () => height }, clientHeight: { get: () => client } })
  cleanup = () => { app.unmount(); chat.dispose() }
  return { state, chat, host, element, following, height: (value: number) => height = value, client: (value: number) => client = value }
}
function resized() { observers.forEach(observer => observer.callback([], {} as ResizeObserver)) }

it('does not snap a typing reader to the bottom when an unchanged background roster is replaced', async () => {
  const view = mount()
  await settle()
  view.element.scrollTop = 540
  view.element.dispatchEvent(new Event('scroll'))
  const input = view.host.querySelector<HTMLTextAreaElement>('textarea')!
  input.focus()
  view.state.draft = 'An unsent draft'
  await settle()
  view.state.tasks = [...view.state.tasks]
  await settle()
  expect(view.element.scrollTop).toBe(540)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('An unsent draft')
  view.state.messages.at(-1)!.text += ' A genuine streamed update.'
  await settle()
  expect(view.element.scrollTop).toBe(540)
})

it.each([[false, false], [true, false], [true, true]])('holds the viewport through response growth, completion and one-shot Latest (inline=%s, mobile=%s)', async (inline, mobile) => {
  const view = mount(inline, mobile)
  await settle()
  view.element.scrollTop = 600
  view.element.dispatchEvent(new Event('scroll'))
  view.state.running = true
  view.height(1300)
  view.state.messages.at(-1)!.text += '\n\nStreaming below the viewport.'
  resized(); await settle()
  expect(view.element.scrollTop).toBe(600)
  expect(view.following.at(-1)).toBe(false)
  view.state.running = false
  view.height(1400)
  resized(); await settle()
  expect(view.element.scrollTop).toBe(600)
  view.host.querySelector<HTMLButtonElement>('.jump-latest')!.click()
  await settle()
  view.element.scrollTop = 1000
  view.element.dispatchEvent(new Event('scroll'))
  view.height(1600)
  resized(); await settle()
  expect(view.element.scrollTop).toBe(1000)
  expect(view.host.querySelector('.jump-latest')).not.toBeNull()
})

it('does not snap an inline thread to the bottom when typing does not change composer height', async () => {
  const view = mount(true)
  await settle()
  view.element.scrollTop = 540
  view.element.dispatchEvent(new Event('scroll'))
  view.state.draft = 'Typing on the same line'
  await settle()
  expect(view.element.scrollTop).toBe(540)
})

it.each([{ movement: 0, native: false }, { movement: 30, native: false }, { movement: 0, native: true }])('anchors older history independently of tail growth (pending movement=$movement, native anchoring=$native)', async scenario => {
  const view = mount()
  await settle()
  view.element.scrollTop = 0
  view.element.dispatchEvent(new Event('scroll'))
  const anchor = view.host.querySelector<HTMLElement>('.message')!
  let nativeApplied = false
  vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => {
    const prepend = view.host.querySelectorAll('.message').length > 2 ? 200 : 0
    if (prepend && scenario.native && !nativeApplied) { view.element.scrollTop += prepend; nativeApplied = true }
    return { top: 100 + prepend - view.element.scrollTop, bottom: 150 + prepend - view.element.scrollTop } as DOMRect
  })
  let release!: () => void
  vi.spyOn(view.chat, 'older').mockImplementation(async () => {
    await new Promise<void>(resolve => release = resolve)
    view.height(1600)
    view.state.messages.unshift({ key: 'older', role: 'user', text: 'Older fictional question' }, { key: 'older-reply', role: 'assistant', text: 'Older fictional answer' })
  })
  view.host.querySelector<HTMLButtonElement>('.older-button')!.click()
  await settle()
  view.height(1400)
  view.state.messages.at(-1)!.text += '\n\nConcurrent streaming below the reader'
  await settle()
  view.element.scrollTop = scenario.movement
  view.element.dispatchEvent(new Event('scroll'))
  release(); await settle(); await settle()
  expect(anchor.getBoundingClientRect().top).toBe(100 - scenario.movement)
  expect(view.element.scrollTop).toBe(200 + scenario.movement)
})

it('retains existing rendering when resize observation is unavailable', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const view = mount()
  await settle()
  expect(view.host.querySelectorAll('.message')).toHaveLength(2)
})

it('allows older history in a replacement chat without applying the old chat position', async () => {
  const view = mount()
  await settle()
  const releases: (() => void)[] = []
  const older = vi.spyOn(view.chat, 'older').mockImplementation(() => new Promise<void>(resolve => releases.push(resolve)))
  const button = view.host.querySelector<HTMLButtonElement>('.older-button')!
  button.click()
  view.state.selected = 'replacement'
  await settle()
  button.click()
  await settle()
  const calls = older.mock.calls.length
  view.element.scrollTop = 321
  for (const release of releases) release()
  await settle(); await settle()
  expect(calls).toBe(2)
  expect(view.element.scrollTop).toBe(321)
})

it.each([[false, false], [true, false], [true, true]])('follows layout growth, but keeps older reading intent (inline=%s, mobile=%s)', async (inline, mobile) => {
  const view = mount(inline, mobile)
  await settle()
  const observed = observers.flatMap(observer => observer.elements)
  expect(observed).toContain(view.element)
  expect(observed).toContain(view.host.querySelector('.transcript > .conversation-width'))
  expect(observed).toContain(view.host.querySelector('.composer-footer'))
  view.element.scrollTop = 600
  view.element.dispatchEvent(new Event('scroll'))
  view.height(1300)
  resized(); await settle()
  expect(view.element.scrollTop).toBe(1300)
  view.client(200)
  resized(); await settle()
  expect(view.element.scrollTop).toBe(1300)
  view.element.scrollTop = 200
  view.element.dispatchEvent(new Event('scroll')); await settle()
  view.height(1600)
  resized(); await settle()
  expect(view.element.scrollTop).toBe(200)
  expect(view.host.querySelector('.jump-latest')).not.toBeNull()
})
