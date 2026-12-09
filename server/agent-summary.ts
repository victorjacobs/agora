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
