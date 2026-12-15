import { extractImageReferences } from './attachments'
import { reasoningText } from './reasoning'
import { imageSource } from './media'
import { withoutRecalledContext } from './memory-context'
import type { HistoryPage, Message, Snapshot } from './types'
import { taskCoveredByNotice, taskRunning, type BackgroundTask } from './tasks'

const hiddenKinds = new Set(['hidden', 'internal_notification'])

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => typeof part?.text === 'string' ? part.text : part?.type === 'image_url' && imageSource(part.image_url?.url || '') ? `![Image](<${imageSource(part.image_url.url)}>)` : '').join('\n')
}

export function historyMessages(page: HistoryPage): Message[] {
  return page.messages.filter(row => !hiddenKinds.has(row.display_kind || '')).flatMap((row, index) => {
    const rowId = row.id ?? row.row_id
    const parts = row.role === 'user' && Array.isArray(row.content) ? row.content.flatMap(part => part?.type === 'image_url' && imageSource(part.image_url?.url || '') ? [imageSource(part.image_url.url)!] : []) : []
    const rawCaption = row.display_content ?? row.text ?? contentText(parts.length && Array.isArray(row.content) ? row.content.filter(part => part?.type !== 'image_url') : row.content)
    const caption = ['user', 'assistant'].includes(row.role) ? withoutRecalledContext(rawCaption) : rawCaption
    const references = row.role === 'user' ? extractImageReferences(caption) : { text: caption, images: [] }
    const images = references.images.length ? references.images : parts
    const text = references.text
    if (caption !== rawCaption && !text.trim() && !images.length) return []
    const reasoning = row.role === 'assistant' ? reasoningText(row, text) : ''
    return [{
      key: rowId === undefined ? `history-${page.pagination.offset}-${index}` : `row-${rowId}`,
      rowId,
      ...(typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) && row.timestamp >= 0 ? { timestamp: row.timestamp } : {}),
      role: row.role,
      text,
      ...(images.length ? { images } : {}),
      kind: row.display_kind || undefined,
      metadata: row.display_metadata || undefined,
      name: row.tool_name || row.name,
      ...(reasoning ? { reasoning: { text: reasoning, active: false } } : {}),
    }]
  })
}

export interface ConversationTurn {
  key: string
  role: 'user' | 'assistant' | 'other'
  blocks: Array<
    { kind: 'text'; key: string; message: Message } |
    { kind: 'tools'; key: string; messages: Message[] }
  >
}

export function conversationTurns(messages: Message[], running: boolean): ConversationTurn[] {
  const turns: ConversationTurn[] = []
  const lastUser = messages.findLastIndex(message => message.role === 'user')
  for (const [index, original] of messages.entries()) {
    if (hiddenKinds.has(original.kind || '')) continue
    const text = ['user', 'assistant'].includes(original.role) ? withoutRecalledContext(original.text, running && original.role === 'assistant' && index === messages.length - 1) : original.text
    const message = text === original.text ? original : { ...original, text }
    if (original.role === 'user' && text !== original.text && !text.trim() && !original.images?.length) continue
    const notification = ['async_delegation_complete', 'process_complete'].includes(message.kind || '')
    if (message.role === 'system' && !notification && message.kind !== 'slash_command') continue
    const liveAnchor = running && index > lastUser && message.key.startsWith('live-') && message.timestamp !== undefined
    if (message.role === 'assistant' && !message.text.trim() && !message.reasoning?.text && !(liveAnchor || running && index === messages.length - 1)) continue
    const role = notification ? 'other' : message.role === 'tool' || message.role === 'assistant' ? 'assistant' : message.role === 'user' ? 'user' : 'other'
    let turn = turns.at(-1)
    if (!turn || role !== 'assistant' || turn.role !== 'assistant') {
      turn = { key: message.key, role, blocks: [] }
      turns.push(turn)
    }
    if (message.role === 'tool') {
      const previous = turn.blocks.at(-1)
      if (previous?.kind === 'tools') previous.messages.push(message)
      else turn.blocks.push({ kind: 'tools', key: message.key, messages: [message] })
    } else turn.blocks.push({ kind: 'text', key: message.key, message })
  }
  return turns
}

export type ConversationItem =
  { kind: 'turn'; key: string; turn: ConversationTurn } |
  { kind: 'tasks'; key: string; tasks: BackgroundTask[] }

export function conversationTimeline(messages: Message[], tasks: BackgroundTask[], running: boolean): ConversationItem[] {
  const finished = new Map<number, BackgroundTask[]>()
  for (const task of tasks.filter(task => !taskRunning(task))) {
    // Only unambiguous saved result coverage replaces a client card; a matching
    // final batch envelope establishes placement, not individual coverage.
    if (messages.some(message => taskCoveredByNotice(task, message))) continue
    const anchor = task.completedAfter
    let index = -1
    if (anchor) {
      const keyed = messages.findIndex(message => message.key === anchor.key || anchor.rowId !== undefined && message.rowId === anchor.rowId)
      // Recovery replaces temporary streaming IDs with stored history IDs.
      const recovered = keyed < 0 && anchor.text ? messages.findLastIndex(message => message.role === anchor.role && message.text.startsWith(anchor.text)) : -1
      index = keyed >= 0 ? keyed : recovered >= 0 ? recovered : -1
    }
    finished.set(index, [...(finished.get(index) || []), task])
  }
  const items: ConversationItem[] = []
  let start = 0
  for (const index of [...finished.keys()].sort((a, b) => a - b)) {
    items.push(...conversationTurns(messages.slice(start, index + 1), running && index === messages.length - 1)
      .map(turn => ({ kind: 'turn' as const, key: turn.key, turn })))
    const rows = finished.get(index)!
    items.push({ kind: 'tasks', key: `tasks-${rows[0]!.key}`, tasks: rows })
    start = index + 1
  }
  items.push(...conversationTurns(messages.slice(start), running).map(turn => ({ kind: 'turn' as const, key: turn.key, turn })))
  return items
}

export function mergeHistory(older: Message[], newer: Message[]): Message[] {
  const seen = new Set<string>()
  return [...older, ...newer].filter(message => {
    if (seen.has(message.key)) return false
    seen.add(message.key)
    return true
  })
}

export function restoreInflight(messages: Message[], snapshot: Snapshot): Message[] {
  const result = [...messages]
  const inflight = snapshot.inflight
  if (!inflight || !(snapshot.running ?? snapshot.info.running) && !inflight.error) return result
  const kind = inflight.display_kind || undefined
  // Snapshots contain model-facing input; compare the same display projection as history.
  const prompt = historyMessages({ session_id: snapshot.session_id, pagination: { offset: 0, returned: 1, limit: 1 }, messages: [
    { role: 'user', content: inflight.user, display_kind: kind, display_metadata: inflight.display_metadata || undefined },
  ] })[0]
  const lastPrompt = result.findLast(message => message.role === 'user' || ['async_delegation_complete', 'process_complete'].includes(message.kind || ''))
  if (inflight.user && prompt && (lastPrompt?.text.trim() !== prompt.text.trim() || lastPrompt?.kind !== prompt.kind
    || JSON.stringify(lastPrompt?.images || []) !== JSON.stringify(prompt.images || []))) {
    result.push({ ...prompt, key: 'inflight-user' })
  }
  if (inflight.assistant) {
    // The inflight body replaces only the current turn's assistant suffix.
    const turnUserIndex = result.findLastIndex(message => message.role === 'user')
    const tail = result.slice(turnUserIndex + 1)
    if (!tail.some(message => message.role === 'assistant' && message.text === inflight.assistant)) {
      result.push({ key: 'inflight-assistant', role: 'assistant', text: inflight.assistant })
    }
  }
  return result
}
