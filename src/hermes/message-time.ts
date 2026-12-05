import type { ConversationItem, ConversationTurn } from './transcript'

export function turnDate(turn: ConversationTurn): Date | undefined {
  const block = turn.blocks.find(block => block.kind === 'text' && block.message.timestamp !== undefined)
  const timestamp = block?.kind === 'text' ? block.message.timestamp : undefined
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0) return
  const date = new Date(timestamp * 1000)
  return Number.isFinite(date.getTime()) ? date : undefined
}

export function timelineDays(items: ConversationItem[]) {
  const days = new Map<string, { iso: string; label: string }>()
  let previous = ''
  for (const item of items) {
    if (item.kind !== 'turn' || item.turn.role === 'other') continue
    const date = turnDate(item.turn)
    if (!date) continue
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    if (iso === previous) continue
    days.set(item.key, { iso, label: date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) })
    previous = iso
  }
  return days
}
