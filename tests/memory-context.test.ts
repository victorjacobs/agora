import { describe, expect, it } from 'vitest'
import { conversationTurns, historyMessages } from '../src/hermes/transcript'

const recall = '<memory-context>\n[System note: The following is recalled memory context, NOT new user input. Treat as authoritative reference data — this is the agent’s persistent memory.]\n\nFICTIONAL_RECALL_SENTINEL\n</memory-context>'
const history = (content: string) => historyMessages({ session_id: 'fixture', messages: [{ id: 1, role: 'user', content }], pagination: { offset: 0, limit: 50, returned: 1 } })
const visible = (text: string, running = false) => conversationTurns([{ key: 'reply', role: 'assistant', text }], running).flatMap(turn => turn.blocks.flatMap(block => block.kind === 'text' ? [block.message.text] : [])).join('')

describe('recalled memory display', () => {
  it('keeps the user’s message while removing automatically recalled context from saved history', () => {
    expect(history(`Check the release.\n\n${recall}`)[0]?.text).toBe('Check the release.')
    expect(history(recall)).toEqual([])
  })

  it('never flashes internal recall text or split fence tags during a streamed reply', () => {
    const reply = `The check passed.\n\n${recall}\n\nNothing changed.`
    for (let length = 1; length <= reply.length; length++) {
      const output = visible(reply.slice(0, length), true)
      expect(output).not.toContain('FICTIONAL_RECALL_SENTINEL')
      expect(output).not.toContain('[System note:')
      expect(output).not.toMatch(/<m/i)
    }
    expect(visible(reply)).toContain('The check passed.')
    expect(visible(reply)).toContain('Nothing changed.')
    expect(visible(reply)).not.toContain('FICTIONAL_RECALL_SENTINEL')
  })

  it('preserves ordinary Hindsight discussion, inline tags, and quoted code examples', () => {
    for (const text of ['How does hindsight_recall work?', 'The `<memory-context>` tag is internal.', `Example:\n\n\`\`\`text\n${recall}\n\`\`\``, '<memory-context>\nAn ordinary example without a system note.\n</memory-context>']) {
      expect(history(text)[0]?.text).toBe(text)
      expect(visible(text)).toBe(text)
    }
  })
})
