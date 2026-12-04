import { conversationTurns, historyMessages, mergeHistory } from './transcript'
import type { HistoryPage, Message } from './types'

export const historyTurnTarget = 20
// Each history window reads at most 500 raw rows, even for one huge turn.
// The existing committed-turn recovery race can restart this bounded read.
export const historyPageCap = 10

export interface HistoryWindow {
  messages: Message[]
  offset: number
  hasOlder: boolean
  error?: unknown
  rawPositions: Map<number, number>
}

function visibleTurns(messages: Message[]) {
  return conversationTurns(messages, false).filter(turn => turn.role !== 'other').length
}

export async function historyWindow(
  first: HistoryPage,
  read: (id: string, profile: string | undefined, offset: number) => Promise<HistoryPage>,
  owns: () => boolean,
  newer: Message[] = [],
): Promise<HistoryWindow | undefined> {
  let page = first
  const result: HistoryWindow = { messages: [], offset: first.pagination.offset, hasOlder: false, rawPositions: new Map() }
  const target = visibleTurns(newer) + historyTurnTarget
  for (let count = 0; count < historyPageCap; count++) {
    if (!owns()) return
    if (page.session_id !== first.session_id || page.profile !== first.profile) {
      result.error = new Error('Chat history changed while loading. Reopen this chat to recover it.')
      break
    }
    if (page.pagination.offset !== result.offset) {
      result.error = new Error('Chat history pagination changed while loading. Retry loading older messages.')
      break
    }
    if (page.messages.length === page.pagination.returned) {
      page.messages.forEach((row, index) => {
        const id = row.id ?? row.row_id
        if (id !== undefined && !result.rawPositions.has(id)) result.rawPositions.set(id, page.pagination.offset + page.pagination.returned - index - 1)
      })
    }
    result.messages = mergeHistory(historyMessages(page), result.messages)
    const offset = page.pagination.offset + page.pagination.returned
    result.hasOlder = page.pagination.returned > 0 && page.pagination.returned === page.pagination.limit && offset > result.offset
    result.offset = offset
    if (!result.hasOlder || count + 1 === historyPageCap || visibleTurns(mergeHistory(result.messages, newer)) >= target) break
    try {
      page = await read(first.session_id, first.profile, result.offset)
    } catch (error) {
      if (!owns()) return
      result.error = error
      break
    }
  }
  return owns() ? result : undefined
}

export function retainHistory(previous: HistoryWindow, refreshed: HistoryWindow): HistoryWindow {
  const shifts = [...refreshed.rawPositions].flatMap(([id, position]) => {
    const old = previous.rawPositions.get(id)
    return old === undefined ? [] : [position - old]
  })
  const shift = shifts[0]
  // Without a stable raw-row overlap, retaining an old prefix would invent its cursor.
  if (shift === undefined || shift < 0 || shifts.some(value => value !== shift) || previous.offset + shift <= refreshed.offset) return refreshed
  const firstShared = refreshed.messages.find(message => message.rowId !== undefined && previous.rawPositions.has(message.rowId))
  const boundary = previous.messages.findIndex(message => message.key === firstShared?.key)
  if (boundary < 0) return refreshed
  return {
    ...refreshed,
    messages: mergeHistory(previous.messages.slice(0, boundary), refreshed.messages),
    offset: previous.offset + shift,
    hasOlder: previous.hasOlder,
    rawPositions: new Map([...previous.rawPositions].map(([id, position]) => [id, position + shift] as const).concat([...refreshed.rawPositions])),
  }
}
