// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { summarizeAgent } from '../server/agent-summary'
import { conversationTurns, historyMessages } from '../src/hermes/transcript'
import type { HistoryPage } from '../src/hermes/types'

it('matches the existing visible-turn projection for hidden context, images, notices and assistant grouping', () => {
  const context = '<memory-context>\n[System note: The following is recalled memory context, private]\nsecret\n</memory-context>'
  const cases: HistoryPage['messages'][] = [
    [{ id: 1, role: 'user', content: 'root' }, { id: 2, role: 'assistant', content: 'one' }, { id: 3, role: 'user', content: context }, { id: 4, role: 'assistant', content: 'two' }],
    [{ id: 1, role: 'user', content: 'root' }, { id: 2, role: 'assistant', content: 'one' }, { id: 3, role: 'assistant', display_kind: 'slash_command', content: 'internal' }, { id: 4, role: 'assistant', content: 'two' }],
    [{ id: 1, role: 'user', content: [{ type: 'image_url', image_url: { url: '/photo.png' } }] }, { id: 2, role: 'assistant', content: 'one' }],
    [{ id: 1, role: 'user', content: 'root' }, { id: 2, role: 'assistant', content: [{ type: 'image_url', image_url: { url: '/result.png' } }] }],
  ]
  for (const messages of cases) {
    const value = page(messages) as HistoryPage
    const visible = conversationTurns(historyMessages(value), false).filter(turn => ['user', 'assistant'].includes(turn.role) && turn.blocks.some(block => block.kind === 'text' && !['async_delegation_complete', 'process_complete', 'slash_command', 'hidden'].includes(block.message.kind || '') && !block.message.tool && (block.message.text.trim() || block.message.images?.length)))
    expect(summarizeAgent(metadata, value, 'chat', 'work').replyCount).toBe(Math.max(0, visible.length - 1))
  }
})

it('runs from a server-only deployment artifact without client runtime modules', () => {
  const directory = mkdtempSync(join(process.env.TMPDIR!, 'agora-summary-runtime-'))
  try {
    const path = join(directory, 'agent-summary.ts')
    copyFileSync(new URL('../server/agent-summary.ts', import.meta.url), path)
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(path)})`], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

const metadata = { id: 'chat', profile: 'work', title: 'Title', last_active: 1700000000, message_count: 9999 }
function page(messages: unknown[], limit = 500) { return { session_id: 'chat', profile: 'work', messages, pagination: { offset: 0, limit, returned: messages.length } } }
it('counts visible conversation turns after the root, never raw rows or tools', () => {
  const summary = summarizeAgent(metadata, page([
    { id: 1, role: 'user', content: 'PRIVATE ROOT' },
    { id: 2, role: 'assistant', content: 'answer part one' },
    { id: 3, role: 'tool', content: 'PRIVATE TOOL' },
    { id: 4, role: 'assistant', content: 'answer part two' },
    { id: 5, role: 'assistant', content: '', reasoning: 'PRIVATE REASONING' },
    { id: 6, role: 'user', content: 'followup' },
    { id: 7, role: 'system', display_kind: 'process_complete', content: 'notice' },
    { id: 8, role: 'assistant', content: 'done' },
    { id: 9, role: 'assistant', content: 'invisible', display_kind: 'hidden' },
  ]), 'chat', 'work')
  expect(summary).toMatchObject({ title: 'Title', updated: 1700000000000, replyCount: 3, latestReplyId: 8, assistantIds: [2, 4, 8] })
  expect(JSON.stringify(summary)).not.toMatch(/PRIVATE|answer part|followup|notice/)
})
it('leaves exact counts unknown at the bound and rejects mismatched identity or pagination', () => {
  const full = page(Array.from({ length: 500 }, (_, i) => ({ id: i + 1, role: i % 2 ? 'assistant' : 'user', content: 'text' })))
  expect(summarizeAgent(metadata, full, 'chat', 'work').replyCount).toBeNull()
  expect(() => summarizeAgent(metadata, { ...full, profile: 'other' }, 'chat', 'work')).toThrow()
  expect(() => summarizeAgent(metadata, { ...full, pagination: { offset: 1, returned: 500, limit: 500 } }, 'chat', 'work')).toThrow()
  expect(summarizeAgent({ ...metadata, last_active: 'yesterday' }, page([]), 'chat', 'work')).not.toHaveProperty('updated')
})
