import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import ChatSurface from '../src/ChatSurface.vue'
import { ChatClient, initialState } from '../src/hermes/chat'
import type { Message } from '../src/hermes/types'

let cleanup = () => {}
beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const seconds = (day: number, hour = 12, minute = 0, year = 2026) => new Date(year, 11, day, hour, minute).getTime() / 1000

function render(messages: Message[]) {
  const state = reactive(initialState())
  Object.assign(state, { messages, selected: 'fictional', connection: 'ready', profile: 'work', historyOffset: 50 })
  const chat = new ChatClient(state)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(() => h(ChatSurface, { state, chat, mobile: false }))
  app.mount(host)
  cleanup = () => { app.unmount(); chat.dispose(); host.remove() }
  const dates = () => [...host.querySelectorAll('.chat-day time')].map(time => time.getAttribute('datetime'))
  return { host, state, dates }
}

it('separates local calendar days without splitting an assistant turn at midnight', () => {
  const { host, dates } = render([
    { key: 'ask', role: 'user', text: 'Check the release.', timestamp: seconds(3, 23, 58) },
    { key: 'progress', role: 'assistant', text: 'Checking.\n\nReading the notes.', timestamp: seconds(3, 23, 59) },
    { key: 'tool', role: 'tool', text: 'Notes read.', tool: { id: 'read', status: 'completed' }, timestamp: seconds(4, 0, 1) },
    { key: 'answer', role: 'assistant', text: 'The release is ready.', timestamp: seconds(4, 0, 2) },
    { key: 'followup', role: 'user', text: 'Check once more.', timestamp: seconds(4, 0, 3) },
  ])
  expect(dates()).toEqual(['2026-12-03', '2026-12-04'])
  expect(host.querySelectorAll('.message')).toHaveLength(3)
  expect(host.querySelectorAll('.turn-activity')).toHaveLength(1)
  expect([...host.querySelectorAll('.chat-day')].every(heading => heading.textContent?.includes('2026'))).toBe(true)
})

it('does not assign a day to missing or invalid historical timestamps', () => {
  const { host, dates } = render([undefined, NaN, Infinity, -1].map((timestamp, index) => ({ key: `unknown-${index}`, role: 'user', text: 'An undated historical message.', timestamp })))
  expect(dates()).toEqual([])
  expect(host.querySelectorAll('.message')).toHaveLength(4)
})

it('deduplicates days after prepending history and adds the next live day without changing raw offsets', async () => {
  const { state, dates } = render([{ key: 'current', role: 'user', text: 'Current day.', timestamp: seconds(4) }])
  expect(dates()).toEqual(['2026-12-04'])
  state.messages.unshift(
    { key: 'prior', role: 'user', text: 'Prior day.', timestamp: seconds(3) },
    { key: 'earlier', role: 'user', text: 'Earlier on the current day.', timestamp: seconds(4, 0) },
  )
  await nextTick()
  expect(dates()).toEqual(['2026-12-03', '2026-12-04'])
  state.messages.push({ key: 'live', role: 'user', text: 'Next day.', timestamp: seconds(5, 0) })
  await nextTick()
  expect(dates()).toEqual(['2026-12-03', '2026-12-04', '2026-12-05'])
  expect(state.historyOffset).toBe(50)
})

it('keeps dates from different years distinct', () => {
  const { host, dates } = render([
    { key: 'old', role: 'user', text: 'Last year.', timestamp: seconds(3, 12, 0, 2025) },
    { key: 'new', role: 'user', text: 'This year.', timestamp: seconds(3) },
  ])
  expect(dates()).toEqual(['2025-12-03', '2026-12-03'])
  const headings = [...host.querySelectorAll('.chat-day')].map(heading => heading.textContent)
  expect(headings[0]).toContain('2025')
  expect(headings[1]).toContain('2026')
})
