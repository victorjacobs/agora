import type { HistoryPage } from '../src/hermes/types.ts'
import type { AgentSummary } from './agent-store.ts'

// Keep this display-only projection server-contained: packaged servers do not ship client modules.
function withoutRecalledContext(text: string): string {
  if (!text.includes('<')) return text
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || []
  const output: string[] = []
  let fence: { marker: string; length: number } | undefined
  let hidden = false, changed = false
  for (const [index, line] of lines.entries()) {
    if (hidden) {
      const end = line.toLowerCase().indexOf('</memory-context>')
      if (end >= 0) { hidden = false; output.push(line.slice(end + '</memory-context>'.length)) }
      continue
    }
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/)
    if (marker) {
      if (!fence) fence = { marker: marker[1]![0]!, length: marker[1]!.length }
      else if (marker[1]![0] === fence.marker && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined
      output.push(line); continue
    }
    if (fence) { output.push(line); continue }
    if (/^ {0,3}<memory-context>[\t ]*(?:\r?\n)?$/i.test(line) && (lines[index + 1] || '').trimStart().startsWith('[System note: The following is recalled memory context,')) {
      hidden = true; changed = true; continue
    }
    output.push(line)
  }
  return changed ? output.join('').trimEnd() : text
}
function imageSource(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const source = value.replace(/^sandbox:/, '')
  if (/[\u0000-\u001f<>]/.test(source)) return undefined
  if (/^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|svg\+xml);base64,[a-z\d+/=\s]+$/i.test(source)) return source
  if (source.startsWith('/') && !source.startsWith('//') || source.startsWith('~/')) return source
  try {
    const url = new URL(source)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* Invalid image references are not visible content. */ }
  return undefined
}

export const AGENT_ASK_LIMIT = 16_384
export const AGENT_OLDEST_LIMIT = 50
function imageCaption(text: string): string {
  const lines = text.split('\n')
  let end = lines.length
  while (end && (lines[end - 1]!.trim() === '[screenshot]' || !lines[end - 1]!.trim())) end--
  let start = end
  while (start) {
    const match = /^@image:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)$/.exec(lines[start - 1]!.trim())
    if (!match) break
    const value = match[1]!
    if (!imageSource(['`', '"', "'"].includes(value[0]!) ? value.slice(1, -1) : value)) return text
    start--
  }
  return start === end ? text : lines.slice(0, start).join('\n').trimEnd()
}
function fileCaption(text: string): string {
  const lines = text.trimEnd().split('\n')
  const names: string[] = []
  while (lines.length) {
    const match = /^@file:(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|(\S+))$/.exec(lines.at(-1)!)
    const path = match && (match[1] || match[2] || match[3] || match[4])
    if (!path || !/^(?:\/(?!\/)|~\/)/.test(path) || !imageSource(path)) break
    names.unshift(path.split('/').at(-1)!)
    lines.pop()
  }
  return names.length ? lines.join('\n').trimEnd() || names.join(', ') : text
}
function withoutImagePayloads(text: string): string | undefined {
  text = text.replace(/!\[[^\]]*\]\(<?data:image\/[^)]*\)/gi, 'Image')
  const references = /data:image\/[^\s)>]+/gi
  let output = '', end = 0
  for (let match; (match = references.exec(text));) {
    output += text.slice(end, match.index) + 'Image'
    end = references.lastIndex
    const header = /^data:image\/[^,\s)>]+;base64,/i.exec(text.slice(match.index))
    if (!header) continue
    const start = match.index + header[0].length
    const payload = text.slice(start)
    // Padding proves the end of whitespace-folded base64; without it, a caption
    // and another payload line cannot be distinguished. Do not cache that root.
    const padded = /^[a-z\d+/\s]*={1,2}(?=$|[\s)>])/i.exec(payload)
    if (padded) {
      const compact = padded[0].replace(/\s/g, '')
      if (!/^(?:[a-z\d+/]{4})*(?:[a-z\d+/]{2}==|[a-z\d+/]{3}=)$/i.test(compact)) return undefined
      end = start + padded[0].length
    } else {
      const single = /^[a-z\d+/]+(?=$|[)>])/i.exec(payload)
      if (!single) return undefined
      end = start + single[0].length
    }
    references.lastIndex = end
  }
  return output + text.slice(end)
}
export function boundedAgentAsk(text: string): string {
  const suffix = '…'
  return text.length > AGENT_ASK_LIMIT ? text.slice(0, AGENT_ASK_LIMIT - suffix.length) + suffix : text
}

export function originalAgentAsk(value: unknown, id: string, profile: string): { ask?: string; rootKey?: string } {
  const page = value as HistoryPage | null
  if (!page || page.session_id !== id || page.profile !== profile || !Array.isArray(page.messages) || page.messages.length > AGENT_OLDEST_LIMIT || page.pagination?.offset !== 0 || page.pagination.limit !== AGENT_OLDEST_LIMIT || page.pagination.returned !== page.messages.length) throw new Error('Invalid Agent oldest identity or page.')
  for (const row of page.messages) {
    if (!row || typeof row.role !== 'string') throw new Error('Invalid Agent oldest row.')
    // Unknown typed events are not evidence of an ordinary human prompt.
    if (row.role !== 'user' || row.display_kind) continue
    const parts = Array.isArray(row.content) ? row.content : []
    const image = parts.some(part => part?.type === 'image_url' && imageSource(part.image_url?.url))
    const raw = row.display_content ?? row.text ?? (typeof row.content === 'string' ? row.content : parts.filter(part => part?.type !== 'image_url').map(part => typeof part?.text === 'string' ? part.text : '').join('\n'))
    if (typeof raw !== 'string') throw new Error('Invalid Agent display content.')
    const text = withoutRecalledContext(raw)
    if (raw !== text && !text.trim() && !image) continue
    if (!text.trim() && !image) return {}
    // Images are display labels only: never copy payloads into the durable cache.
    const display = withoutImagePayloads(fileCaption(imageCaption(text)))
    if (display === undefined) return {}
    const marker = row.id ?? row.row_id
    return { ask: boundedAgentAsk(display.trim() ? display : 'Image'), ...(Number.isSafeInteger(marker) && marker! >= 0 ? { rootKey: `row-${marker}` } : {}) }
  }
  return {}
}

export const AGENT_SUMMARY_LIMIT = 500
export const AGENT_SUMMARY_TTL = 15_000
const hidden = new Set(['hidden', 'internal_notification'])
const notices = new Set(['async_delegation_complete', 'process_complete', 'slash_command'])

export function summarizeAgent(metadata: unknown, value: unknown, id: string, profile: string): AgentSummary {
  const stored = metadata as { id?: unknown; profile?: unknown; title?: unknown; last_active?: unknown } | null
  const page = value as HistoryPage | null
  if (!stored || stored.id !== id || stored.profile !== profile || !page || page.session_id !== id || page.profile !== profile || !Array.isArray(page.messages) || page.messages.length > AGENT_SUMMARY_LIMIT || page.pagination?.offset !== 0 || page.pagination.limit !== AGENT_SUMMARY_LIMIT || page.pagination.returned !== page.messages.length) throw new Error('Invalid Agent summary identity or page.')
  const turns: Array<{ role: string; visible: boolean }> = []
  const assistantIds: number[] = []
  for (const row of page.messages) {
    if (!row || typeof row.role !== 'string') throw new Error('Invalid Agent history row.')
    if (hidden.has(row.display_kind || '')) continue
    if (row.role === 'system' && !notices.has(row.display_kind || '')) continue
    const parts = Array.isArray(row.content) ? row.content : []
    const image = row.role === 'user' && parts.some(part => part?.type === 'image_url' && imageSource(part.image_url?.url))
    const raw = row.display_content ?? row.text ?? (typeof row.content === 'string' ? row.content : parts.filter(part => !image || part?.type !== 'image_url').map(part => typeof part?.text === 'string' ? part.text : part?.type === 'image_url' && imageSource(part.image_url?.url) ? `![Image](<${imageSource(part.image_url.url)}>)` : '').join('\n'))
    const text = withoutRecalledContext(raw)
    if (raw !== text && !text.trim() && !image) continue
    if (row.role === 'assistant' && !text.trim() && !row.reasoning && !row.reasoning_content && !row.reasoning_details) continue
    const role = ['async_delegation_complete', 'process_complete'].includes(row.display_kind || '') ? 'other' : ['assistant', 'tool'].includes(row.role) ? 'assistant' : row.role === 'user' ? 'user' : 'other'
    const visible = ['user', 'assistant'].includes(row.role) && !notices.has(row.display_kind || '') && Boolean(text.trim() || image)
    const previous = turns.at(-1)
    if (role === 'assistant' && previous?.role === 'assistant') previous.visible ||= visible
    else turns.push({ role, visible })
    const marker = row.id ?? row.row_id
    if (visible && row.role === 'assistant' && Number.isSafeInteger(marker) && marker! > 0) assistantIds.push(marker!)
  }
  const visible = turns.filter(turn => ['user', 'assistant'].includes(turn.role) && turn.visible)
  const complete = page.messages.length < AGENT_SUMMARY_LIMIT && (!visible.length || visible[0]!.role === 'user')
  const seconds = stored.last_active
  const updated = typeof seconds === 'number' && seconds >= 0 && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : undefined
  return { ...(typeof stored.title === 'string' ? { title: stored.title.slice(0, 512) } : {}), ...(updated === undefined ? {} : { updated }), replyCount: complete ? Math.max(0, visible.length - 1) : null, latestReplyId: Math.max(0, ...assistantIds), assistantIds, cachedAt: Date.now() }
}
