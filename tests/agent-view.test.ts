import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import AgentView from '../src/AgentView.vue'
import { AgentChannel, agentChannelState } from '../src/hermes/agent-channel'
import { initialState, type ChatClient } from '../src/hermes/chat'

let cleanup = () => {}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function fixture() {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const state = reactive(agentChannelState())
  state.loaded = true
  state.entries = [{ id: 'root', order: 1, created: Date.UTC(2026, 11, 4, 17, 5), ask: 'Original first ask', replyCount: 3 }]
  const channel = new AgentChannel(state)
  const open = vi.spyOn(channel, 'open').mockResolvedValue()
  const host = document.createElement('div'); document.body.append(host)
  const app = createApp({ render: () => h(AgentView, { channel, state, mobile: false, keyboardVisible: false, active: true, status: () => 'working' }) })
  app.mount(host)
  cleanup = () => { app.unmount(); host.remove(); channel.dispose() }
  return { state, host, channel, open }
}
it('renders only the original ask and an accessible reply link, never answer excerpts or later partial-window questions', async () => {
  const { host, state, open } = fixture()
  const child = reactive(initialState())
  Object.assign(child, { connection: 'ready', hasOlder: true, messages: [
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
    expect(host.querySelector('.agent-byline time')?.textContent).toBe('17:05')
  })
})
