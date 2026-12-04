import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h } from 'vue'
import ConversationTurn from '../src/ConversationTurn.vue'
import { conversationTurns, historyMessages } from '../src/hermes/transcript'
import type { HistoryPage } from '../src/hermes/types'

let cleanup = () => {}
afterEach(() => cleanup())

function render(messages: HistoryPage['messages']) {
  const page = { session_id: 'fixture', messages, pagination: { offset: 0, returned: messages.length, limit: 50 } }
  const turns = conversationTurns(historyMessages(page), false)
  const host = document.createElement('div')
  const app = createApp(() => h('div', turns.map(turn => h(ConversationTurn, { turn, thinking: false }))))
  app.mount(host)
  cleanup = () => app.unmount()
  return host
}

const seconds = (hour: number, minute: number) => new Date(2026, 11, 4, hour, minute).getTime() / 1000

describe('message timestamps', () => {
  it('shows one saved 24-hour timestamp per visible chat turn, not each tool or progress block', () => {
    const host = render([
      { id: 1, role: 'user', content: 'Check the release.', timestamp: seconds(0, 4) },
      { id: 2, role: 'assistant', content: 'Checking the files.', timestamp: seconds(0, 5) },
      { id: 3, role: 'tool', name: 'read_file', content: 'File contents', timestamp: seconds(0, 6) },
      { id: 4, role: 'assistant', content: 'The release is ready.', timestamp: seconds(0, 7) },
      { id: 5, role: 'user', content: 'Thanks.', timestamp: seconds(13, 7) },
    ])
    const times = [...host.querySelectorAll('time.message-time')]
    expect(times.map(time => time.textContent)).toEqual(['00:04', '00:05', '13:07'])
    expect(times[1]?.getAttribute('datetime')).toBe(new Date(seconds(0, 5) * 1000).toISOString())
    expect(host.querySelectorAll('.message.has-timestamp')).toHaveLength(3)
    expect([...host.querySelectorAll('.message-author')].map(author => author.textContent)).toEqual(['You', 'Hermes', 'You'])
  })

  it('omits missing or invalid timestamps rather than substituting the current time', () => {
    const host = render([undefined, null, '13:07', NaN, Infinity, -1].map((timestamp, index) => ({ id: index + 1, role: 'user', content: 'A stored message.', timestamp })))
    expect(host.querySelector('time, .has-timestamp')).toBeNull()
  })

  it('keeps a steer marker beside the sender without inserting a block before the message', () => {
    const host = render([{ role: 'user', content: 'Internal steer envelope', display_kind: 'steer', display_content: 'Check the tests first.' }])
    const author = host.querySelector('.message-author')!
    expect(author.textContent).toBe('You (steer)')
    expect(author.querySelector('.message-modifier')?.textContent).toBe(' (steer)')
    expect(author.nextElementSibling?.firstElementChild?.classList.contains('markdown')).toBe(true)
    expect(host.querySelector('.message-kind')).toBeNull()
    expect(host.querySelector('.markdown')?.textContent).toContain('Check the tests first.')
    expect(host.textContent).not.toContain('Internal steer envelope')
  })
})
