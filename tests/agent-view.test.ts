import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref } from 'vue'
import AgentView from '../src/AgentView.vue'
import { AgentChannel, agentChannelState } from '../src/hermes/agent-channel'
import { initialState, type ChatClient } from '../src/hermes/chat'
import { deferred } from './helpers/deferred'

let cleanup = () => {}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function fixture(make?: () => ChatClient) {
  let resize: ResizeObserverCallback = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {} disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  const state = reactive(agentChannelState())
  const channel = new AgentChannel(state, undefined, make)
  channel.scope('https://hermes.test', 'alice', 'work')
  state.loaded = true
  state.entries = [{ id: 'root', order: 1, created: Date.UTC(2026, 11, 4, 17, 5), ask: 'Original first ask', replyCount: 3 }]
  const open = vi.spyOn(channel, 'open')
  if (!make) open.mockResolvedValue()
  const host = document.createElement('div'); document.body.append(host)
  const active = ref(true), mobile = ref(false)
  const app = createApp({ render: () => h(AgentView, { channel, state, mobile: mobile.value, keyboardVisible: false, active: active.value, status: () => 'working' }) })
  app.mount(host)
  cleanup = () => { app.unmount(); host.remove(); channel.dispose() }
  return { state, host, channel, open, active, mobile, resize: () => resize([], {} as ResizeObserver) }
}
it.each(['mobile', 'desktop', 'leave-return', 'resize-return', 'viewport-resize', 'selected'] as const)('opens a newly mapped ask only from the unchanged mobile inbox: %s', async mode => {
  const { state, host, channel, open, active, mobile } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', draft: 'New independent ask' })
  state.root = { state: child, dispose() {}, canSend: () => true, canSteer: () => false } as unknown as ChatClient
  state.modelReady = true
  mobile.value = mode !== 'desktop'
  if (mode === 'selected') state.selected = 'root'
  const mapped = deferred<void>()
  const launch = vi.spyOn(channel, 'launch').mockImplementation(async onMapped => { await mapped.promise; onMapped?.('exact-new-id') })
  await nextTick()
  host.querySelector<HTMLFormElement>('.agent-channel form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  expect(launch).toHaveBeenCalledOnce()
  if (mode === 'leave-return') { active.value = false; await nextTick(); active.value = true; await nextTick() }
  if (mode === 'resize-return') { mobile.value = false; await nextTick(); mobile.value = true; await nextTick() }
  if (mode === 'viewport-resize') window.dispatchEvent(new Event('resize'))
  mapped.resolve()
  await vi.waitFor(() => expect(launch.mock.settledResults[0]?.type).toBe('fulfilled'))
  if (mode === 'mobile' || mode === 'viewport-resize') expect(open).toHaveBeenCalledExactlyOnceWith('exact-new-id')
  else expect(open).not.toHaveBeenCalled()
})
it('keeps one inbox and a quiet desktop thread placeholder, including zero asks', async () => {
  const { host, state } = fixture()
  const inbox = host.querySelector('.agent-channel')
  expect(host.querySelector('.agent-thread-placeholder')?.textContent?.trim()).toBe('Select a thread')
  expect(host.querySelector('.agent-thread-placeholder svg')).not.toBeNull()
  expect(host.querySelector('.agent-thread-placeholder textarea')).toBeNull()
  state.entries = []; await nextTick()
  expect(host.querySelector('.agent-channel')).toBe(inbox)
  expect(host.querySelector('.agent-thread-placeholder')).not.toBeNull()
  state.selected = 'root'; await nextTick()
  expect(host.querySelector('.agent-channel')).toBe(inbox)
  expect(host.querySelector('.agent-thread-placeholder')).toBeNull()
  expect(host.querySelector('.agent-thread')).not.toBeNull()
})
it('filters asks by actual unread state and keeps the selected thread independent of the filter', async () => {
  const { host, state } = fixture()
  state.entries.push({ id: 'unread', order: 2, created: Date.now(), ask: 'Unread ask', unread: true })
  await nextTick()
  const filter = [...host.querySelectorAll<HTMLButtonElement>('.inbox-filters button')].find(button => button.textContent?.startsWith('Unread'))!
  filter.click(); await nextTick()
  expect(host.querySelectorAll('.agent-ask')).toHaveLength(1)
  expect(host.querySelector('.agent-question')?.textContent).toContain('Unread ask')
  state.entries[1]!.unread = false; await nextTick()
  expect(host.querySelectorAll('.agent-ask')).toHaveLength(0)
  expect(host.textContent).toContain('No unread requests')
})
it('keeps routine root setup quiet while retaining actual connection warnings', async () => {
  const { host, state } = fixture()
  const child = reactive(initialState())
  state.root = { state: child, dispose() {}, canSend: () => false, canSteer: () => false } as unknown as ChatClient
  state.busy = true
  await nextTick()
  const input = host.querySelector('#agent-root')
  for (const connection of ['connecting', 'recovering', 'ready'] as const) {
    child.connection = connection
    await nextTick()
    expect(host.querySelector('.agent-channel > .banner')).toBeNull()
    expect(host.querySelector('#agent-root')).toBe(input)
    expect(host.querySelector<HTMLButtonElement>('.agent-channel .send')!.disabled).toBe(true)
  }
  for (const connection of ['reconnecting', 'failed', 'expired', 'closed', 'connecting', 'recovering'] as const) {
    child.connection = connection
    child.error = 'Fictional connection failure'
    await nextTick()
    expect(host.querySelector('.agent-channel > .banner')?.textContent).toContain(child.error)
  }
  child.error = ''; child.connection = 'reconnecting'
  await nextTick()
  expect(host.querySelector('.agent-channel > .banner')).not.toBeNull()
})

it('keeps feed metadata stable during cold and warm thread opening without flashing an empty chat', async () => {
  let loading = deferred<void>()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', principal: 'alice', endpoint: 'https://hermes.test', profile: 'work', launchProfile: 'work' })
  const client = { state: child, start: vi.fn(async () => {}), dispose: vi.fn(), canSend: () => false, canSteer: () => false, open: vi.fn(async () => {
    child.selected = 'root'; child.connection = 'recovering'
    await loading.promise
    child.messages = [
      { key: 'root', role: 'user', text: 'Original first ask' },
      { key: 'answer', role: 'assistant', text: 'First answer' },
      { key: 'followup', role: 'user', text: 'Followup' },
      { key: 'last', role: 'assistant', text: 'Last answer' },
    ]
    child.historyOffset = 4; child.runtime = 'runtime'; child.connection = 'ready'
  }) } as unknown as ChatClient
  const { host, state, channel } = fixture(() => client)
  host.querySelector<HTMLButtonElement>('.agent-ask-actions button')!.click()
  await vi.waitFor(() => expect(client.open).toHaveBeenCalledOnce())
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toBe('Running')
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('3 replies')
  expect(host.querySelector('.agent-thread-loading')?.textContent).toBe('Opening thread…')
  expect(host.querySelector('.agent-thread .empty-conversation, .agent-thread textarea')).toBeNull()
  host.querySelector<HTMLButtonElement>('[aria-label="Thread actions"]')!.click(); await nextTick()
  const openChat = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === 'Open chat')!
  expect(openChat.disabled).toBe(true)
  openChat.closest<HTMLElement>('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  loading.resolve(); await vi.waitFor(() => expect(child.connection).toBe('ready')); await nextTick()
  expect(host.querySelector('.agent-thread textarea')).not.toBeNull()
  channel.close(); await nextTick()
  state.entries[0]!.replyCount = undefined
  loading = deferred<void>()
  host.querySelector<HTMLButtonElement>('.agent-ask-actions button')!.click()
  await vi.waitFor(() => expect(client.open).toHaveBeenCalledTimes(2))
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('3 replies')
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toBe('Running')
  expect(host.querySelector('.agent-thread')?.textContent).toContain('Last answer')
  expect(host.querySelector('.agent-thread-loading')).toBeNull()
  loading.resolve()
})
it('renders only the original ask and an accessible reply link, never answer excerpts or later partial-window questions', async () => {
  const { host, state, open } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', selected: 'root', hasOlder: true, messages: [
    { key: 'later', role: 'user', text: 'A later followup' },
    { key: 'answer', role: 'assistant', text: 'Private full assistant answer' },
  ] })
  state.threads.set('root', { state: child, dispose() {} } as unknown as ChatClient)
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain('Original first ask')
  expect(host.querySelector('.agent-feed')?.textContent).not.toContain('A later followup')
  expect(host.querySelector('.agent-feed')?.textContent).not.toContain('Private full assistant answer')
  const link = host.querySelector<HTMLButtonElement>('.agent-ask-actions button')!
  expect(link.textContent).toBe('Replies')
  expect(link.getAttribute('aria-label')).toContain('Open thread')
  link.click()
  expect(open).toHaveBeenCalledWith('root')
  expect(host.querySelector('.agent-ask-actions [role=status]')).toBeNull()
  child.running = true; await nextTick()
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toContain('Running')
  child.approvals = [{} as never]; await nextTick()
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toContain('Waiting for input')
  child.connection = 'reconnecting'; await nextTick()
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toContain('Unknown')
})
it('shows the selected thread model beneath its heading, not the new-ask model or a loading fallback', async () => {
  const { host, state } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { selected: 'root', connection: 'ready', model: 'thread-model', provider: 'thread-provider', messages: [{ key: 'root', role: 'user', text: 'Original first ask' }] })
  state.root = { state: { ...initialState(), model: 'new-ask-model' }, dispose() {} } as unknown as ChatClient
  state.threads.set('root', { state: child, dispose() {}, canSend: () => false, canSteer: () => false } as unknown as ChatClient)
  state.selected = 'root'
  await nextTick()
  const label = () => host.querySelector('.agent-thread-header .thread-model')
  expect(label()?.textContent).toBe('thread-model')
  expect(label()?.getAttribute('title')).toContain('thread-provider')
  expect(host.querySelector('.agent-thread-header')?.textContent).not.toContain('new-ask-model')
  child.model = 'updated-thread-model'; await nextTick()
  expect(label()?.textContent).toBe('updated-thread-model')
  child.selected = 'different'; await nextTick()
  expect(label()).toBeNull()
  child.selected = 'root'; child.model = ''; await nextTick()
  expect(label()).toBeNull()
})
it('blocks root Send during model restoration and exposes an explicit preference retry without locking the draft', async () => {
  const { host, state, channel } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', draft: 'Keep my model and draft' })
  state.root = { state: child, dispose() {}, canSend: () => true, canSteer: () => false } as unknown as ChatClient
  state.modelRestoring = true
  await nextTick()
  const send = () => host.querySelector<HTMLButtonElement>('.agent-channel .send')!
  expect(send().disabled).toBe(true)
  expect(host.querySelector<HTMLTextAreaElement>('#agent-root')?.disabled).toBe(false)
  state.modelRestoring = false; state.modelError = 'Saved model unavailable. Retry or pick an available model.'
  const retry = vi.spyOn(channel, 'retryModelPreference').mockResolvedValue()
  await nextTick()
  expect(send().disabled).toBe(true)
  const warning = host.querySelector('.agent-channel .banner[role=alert]')!
  expect(warning.textContent).toContain('Saved model unavailable')
  warning.querySelector<HTMLButtonElement>('button')!.click()
  expect(retry).toHaveBeenCalledOnce()
  state.modelReady = true; state.modelError = 'Model preference not saved. Retry to remember it next launch.'
  await nextTick()
  expect(send().disabled).toBe(false)
  expect(child.draft).toBe('Keep my model and draft')
})
it('renders the cached original ask immediately instead of the generated title without a prompt preview', async () => {
  const { host, state } = fixture()
  Object.assign(state, { summaryCache: true })
  Object.assign(state.entries[0]!, { title: 'Cached thread title', replyCount: 7, unread: true, updated: 1796650200000 })
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain('Original first ask')
  expect(host.querySelector('.agent-question')?.textContent).not.toContain('Cached thread title')
  expect(host.querySelector('.agent-question')?.textContent).not.toContain('Loading')
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('7 replies')
  expect(host.querySelector('.agent-ask-actions button')?.getAttribute('title')).toMatch(/^Updated /)
  expect(host.querySelector('[aria-label="Unread replies"]')).not.toBeNull()
})
it('never presents a generated title as the user message when the original ask is missing', async () => {
  const { host, state } = fixture()
  state.summaryCache = true
  Object.assign(state.entries[0]!, { ask: undefined, title: 'Generated summary is not my message', cachedAt: 0 })
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain('Loading first message…')
  state.entries[0]!.cachedAt = 100
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain('First message unavailable')
  expect(host.querySelector('.agent-feed')?.textContent).not.toContain('Generated summary is not my message')
})
it('renders cached original messages as literal text, including newlines and HTML', async () => {
  const { host, state } = fixture()
  state.summaryCache = true
  state.entries[0]!.ask = 'First line\n<img src=x onerror=alert(1)>\nLast line'
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain(state.entries[0]!.ask)
  expect(host.querySelector('.agent-question img')).toBeNull()
})
it('marks unread thread replies with a dot and emphasized reply link without replacing running status', async () => {
  const { host, state } = fixture()
  Object.assign(state.entries[0]!, { unread: true })
  await nextTick()
  const link = host.querySelector<HTMLButtonElement>('.agent-ask-actions button')!
  expect(link.classList.contains('has-unread')).toBe(true)
  expect(link.querySelector('[aria-label="Unread replies"]')).not.toBeNull()
  expect(link.textContent).toBe('3 replies')
  expect(host.querySelector('.agent-ask-actions [role=status]')?.textContent).toContain('Running')
  Object.assign(state.entries[0]!, { unread: false })
  await nextTick()
  expect(link.classList.contains('has-unread')).toBe(false)
  expect(link.querySelector('.unread-reply')).toBeNull()
})
it('keeps a New divider before the first unread assistant turn until the thread is closed', async () => {
  const { host, state } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', selected: 'root', messages: [
    { key: 'row-1', role: 'user', text: 'Original first ask' },
    { key: 'row-2', role: 'assistant', text: 'Already read answer' },
    { key: 'row-3', role: 'user', text: 'Followup' },
    { key: 'row-4', role: 'assistant', text: '', reasoning: { text: 'Check the fixture', active: false } },
    { key: 'row-5', role: 'tool', text: 'Fixture result' },
    { key: 'row-6', role: 'assistant', text: 'New answer' },
  ] })
  state.threads.set('root', { state: child, dispose() {}, canSend: () => false, canSteer: () => false } as unknown as ChatClient)
  Object.assign(state.entries[0]!, { unread: true, unreadKey: 'row-6' })
  state.selected = 'root'
  await nextTick(); await nextTick()
  const divider = host.querySelector('.unread-divider')!
  expect(divider?.textContent).toBe('New')
  expect(divider.previousElementSibling?.textContent).toContain('Followup')
  expect(divider.nextElementSibling?.textContent).toContain('New answer')
  Object.assign(state.entries[0]!, { unread: false, unreadKey: undefined })
  await nextTick()
  expect(host.querySelectorAll('.unread-divider')).toHaveLength(1)
  state.selected = ''; await nextTick()
  state.selected = 'root'; await nextTick(); await nextTick()
  expect(host.querySelector('.unread-divider')).toBeNull()
})
it('acknowledges replies only in a visible thread following the latest messages', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const { host, state, channel, active } = fixture()
  const reading = vi.fn()
  Object.assign(channel, { setReading: reading })
  const child = reactive(initialState())
  Object.assign(child, { selected: 'root', connection: 'ready', messages: [{ key: 'root', role: 'user', text: 'Original first ask' }] })
  state.threads.set('root', { state: child, dispose() {}, canSend: () => false, canSteer: () => false } as unknown as ChatClient)
  state.selected = 'root'
  await nextTick(); await nextTick()
  expect(reading).toHaveBeenLastCalledWith('root')
  const scroll = host.querySelector<HTMLElement>('.agent-thread .chat-scroll')!
  Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } })
  scroll.scrollTop = 100; scroll.dispatchEvent(new Event('scroll')); await nextTick()
  expect(reading).toHaveBeenLastCalledWith('')
  scroll.scrollTop = 800; scroll.dispatchEvent(new Event('scroll')); await nextTick()
  expect(reading).toHaveBeenLastCalledWith('root')
  visibility.mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')); await nextTick()
  expect(reading).toHaveBeenLastCalledWith('')
  visibility.mockReturnValue('visible'); document.dispatchEvent(new Event('visibilitychange')); await nextTick()
  expect(reading).toHaveBeenLastCalledWith('root')
  active.value = false; await nextTick()
  expect(reading).toHaveBeenLastCalledWith('')
  active.value = true; await nextTick()
  expect(reading).toHaveBeenLastCalledWith('root')
})
it('shows proven reply totals, includes followups, and does not count activity-only turns or notices', async () => {
  const { host, state } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', historyOffset: 7, messages: [
    { key: 'first', role: 'user', text: 'Original first ask' },
    { key: 'reason', role: 'assistant', text: '', reasoning: { text: 'Internal reasoning', active: false } },
    { key: 'tool', role: 'tool', text: 'Raw tool output' },
    { key: 'answer', role: 'assistant', text: 'Progress paragraph' },
    { key: 'answer-2', role: 'assistant', text: 'Final paragraph' },
    { key: 'notice', role: 'system', kind: 'process_complete', text: 'System notice' },
    { key: 'followup', role: 'user', text: 'Followup' },
    { key: 'tool-only', role: 'tool', text: 'Only a tool' },
  ] })
  state.threads.set('root', { state: child, dispose() {} } as unknown as ChatClient)
  await nextTick()
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('2 replies')
  child.messages = [child.messages[0]!]; await nextTick()
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('Reply')
  child.messages.push({ key: 'reply', role: 'assistant', text: 'Answer' }); await nextTick()
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('1 reply')
  child.hasOlder = true; await nextTick()
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('Replies')
})
it.each([0, 50])('anchors the visible ask when older pages arrive after the reader moves %s pixels', async movement => {
  const { host, state, channel } = fixture()
  await nextTick(); await nextTick()
  const feed = host.querySelector<HTMLElement>('.agent-feed')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1500 }, clientHeight: { configurable: true, value: 400 } })
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 400 } as DOMRect)
  const anchor = host.querySelector<HTMLElement>('[data-agent-id=root]')!
  vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top: 80 + (host.querySelectorAll('.agent-ask').length - 1) * 100 - feed.scrollTop, bottom: 180 + (host.querySelectorAll('.agent-ask').length - 1) * 100 - feed.scrollTop } as DOMRect))
  state.hasMore = true
  feed.scrollTop = 0; feed.dispatchEvent(new Event('scroll'))
  await nextTick()
  const pending = deferred<void>()
  const refresh = vi.spyOn(channel, 'refresh').mockImplementation(async () => {
    await pending.promise
    state.entries.unshift({ id: 'older', order: 0, created: 1, ask: 'Earlier ask' })
  })
  host.querySelector<HTMLButtonElement>('.load-more')!.click()
  feed.scrollTop = movement; feed.dispatchEvent(new Event('scroll'))
  const before = anchor.getBoundingClientRect().top
  pending.resolve()
  await vi.waitFor(() => expect(host.querySelectorAll('.agent-ask')).toHaveLength(2))
  await nextTick(); await nextTick()
  expect(refresh).toHaveBeenCalledWith(true)
  expect(anchor.getBoundingClientRect().top).toBe(before)
  expect(feed.scrollTop).toBe(100 + movement)
})
it('keeps the original reading anchor while newly prepended previews expand above it', async () => {
  const { host, state } = fixture()
  await nextTick(); await nextTick()
  const feed = host.querySelector<HTMLElement>('.agent-feed')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1500 }, clientHeight: { configurable: true, value: 400 } })
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 400 } as DOMRect)
  const anchor = host.querySelector<HTMLElement>('[data-agent-id=root]')!
  vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top: 80 + (host.querySelector('[data-agent-id=older]')?.textContent?.includes('Expanded') ? 100 : 0) - feed.scrollTop, bottom: 180 + (host.querySelector('[data-agent-id=older]')?.textContent?.includes('Expanded') ? 100 : 0) - feed.scrollTop } as DOMRect))
  feed.scrollTop = 0; feed.dispatchEvent(new Event('scroll'))
  state.entries.unshift({ id: 'older', order: 0, created: 1, ask: 'Short preview' })
  await nextTick(); await nextTick()
  const older = host.querySelector<HTMLElement>('[data-agent-id=older]')!
  vi.spyOn(older, 'getBoundingClientRect').mockReturnValue({ top: 20, bottom: 70 } as DOMRect)
  state.entries[0]!.ask = 'Expanded preview'
  await nextTick(); await nextTick()
  expect(anchor.getBoundingClientRect().top).toBe(80)
  expect(feed.scrollTop).toBe(100)
})
it('does not pull a reader when only reply totals or errors change', async () => {
  const { host, state } = fixture()
  await nextTick()
  const feed = host.querySelector<HTMLElement>('.agent-feed')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1500 }, clientHeight: { configurable: true, value: 400 } })
  feed.scrollTop = 200
  feed.dispatchEvent(new Event('scroll'))
  state.entries[0]!.replyCount = 4
  state.entries[0]!.error = 'Chat replies unavailable'
  await nextTick(); await nextTick()
  expect(feed.scrollTop).toBe(200)
  expect(host.querySelector('.agent-ask-actions button')?.textContent).toBe('4 replies')
})
it('opens an already-loaded chronological feed at its newest ask', async () => {
  const { host } = fixture()
  const feed = host.querySelector<HTMLElement>('.agent-feed')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1500 }, clientHeight: { configurable: true, value: 400 } })
  await nextTick(); await nextTick()
  expect(feed.scrollTop).toBe(1500)
})
it('keeps the newest ask pinned as previews expand, unless the reader scrolls up', async () => {
  const { host, state, resize } = fixture()
  const feed = host.querySelector<HTMLElement>('.agent-feed')!
  let height = 1500
  Object.defineProperties(feed, { scrollHeight: { configurable: true, get: () => height }, clientHeight: { configurable: true, value: 400 } })
  await nextTick(); await nextTick()
  state.entries[0]!.ask = 'The full ask arrives after its placeholder.'
  height = 1800
  resize(); await nextTick(); await nextTick()
  expect(feed.scrollTop).toBe(1800)
  feed.scrollTop = 200
  feed.dispatchEvent(new Event('scroll'))
  height = 2100
  resize(); await nextTick(); await nextTick()
  expect(feed.scrollTop).toBe(200)
})

it('never promotes a partial-window followup while the original ask is still loading', async () => {
  const { host, state } = fixture()
  state.entries[0]!.ask = undefined
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', hasOlder: true, messages: [{ key: 'later', role: 'user', text: 'Not the root' }] })
  state.threads.set('root', { state: child, dispose() {} } as unknown as ChatClient)
  await nextTick()
  expect(host.querySelector('.agent-question')?.textContent).toContain('Loading chat…')
  expect(host.querySelector('.agent-question')?.textContent).not.toContain('Not the root')
})
it('uses 24-hour timestamps even in an AM/PM locale', () => {
  const { host, state } = fixture()
  const options = vi.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('17:05')
  state.entries[0]!.created += 1
  // Re-rendering is covered by the feed; inspect the formatter's next call.
  return nextTick().then(() => {
    expect(options).toHaveBeenCalledWith([], expect.objectContaining({ hourCycle: 'h23' }))
    expect(host.querySelector('.agent-ask-actions time')?.textContent).toBe('17:05')
  })
})
