import { afterEach, expect, it, vi } from 'vitest'
import { HermesApi } from '../src/hermes/api'
import { ChatClient, initialState } from '../src/hermes/chat'
import { Gateway } from '../src/hermes/gateway'
import { conversationTurns } from '../src/hermes/transcript'
import type { HistoryPage } from '../src/hermes/types'
import { deferred } from './helpers/deferred'

function toolHeavyRows(turns: number): HistoryPage['messages'] {
  return Array.from({ length: turns }, (_, turn) => [
    { role: 'user', content: `Question ${turn}` },
    ...Array.from({ length: 18 }, (_, step) => ({ role: step % 2 ? 'tool' : 'assistant', content: `Step ${turn}/${step}` })),
    { role: 'assistant', content: `Answer ${turn}` },
  ]).flat().map((row, id) => ({ ...row, id }))
}

function page(rows: HistoryPage['messages'], offset = 0, id = 'a', profile = 'work'): HistoryPage {
  return { session_id: id, profile, messages: rows.slice(Math.max(0, rows.length - offset - 50), rows.length - offset), pagination: { offset, limit: 50, returned: Math.min(50, Math.max(0, rows.length - offset)) } }
}

function setup(rows: HistoryPage['messages']) {
  const state = initialState()
  state.connection = 'ready'
  state.profile = 'work'
  const api = new HermesApi()
  const gateway = new Gateway()
  vi.spyOn(api, 'history').mockImplementation(async (id, profile, offset = 0) => page(rows, offset, id, profile))
  vi.spyOn(api, 'sessions').mockResolvedValue({ sessions: [], total: 0 })
  vi.spyOn(gateway, 'request').mockImplementation(async (method, params) => {
    if (method === 'session.resume') return { session_id: `runtime-${params?.session_id}`, stored_session_id: params?.session_id, info: {}, running: false }
    if (method === 'approval.pending') return { approvals: [] }
    if (method === 'subagent.list') return { subagents: [] }
    if (method === 'process.list') return { processes: [] }
    if (method === 'model.options') return { providers: [] }
    return {}
  })
  const chat = new ChatClient(state, api, gateway, { origin: 'https://fixture.test', selected: () => '', select: () => {} })
  clients.push(chat)
  return { state, api, gateway, chat }
}
const clients: ChatClient[] = []
afterEach(() => { clients.splice(0).forEach(chat => chat.dispose()); vi.restoreAllMocks(); localStorage.clear() })
const visible = (messages: ReturnType<typeof initialState>['messages']) => conversationTurns(messages, false).filter(turn => turn.role !== 'other').length

it('fills a useful chronological window rather than fifty tool-heavy raw rows', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  await chat.open('a', 'work')
  expect(visible(state.messages)).toBeGreaterThanOrEqual(20)
  expect(state.messages.map(message => message.rowId)).toEqual(rows.slice(-state.historyOffset).map(row => row.id))
  expect(api.history).toHaveBeenCalledTimes(4)
  expect(state.historyOffset).toBe(200)
  expect(state.hasOlder).toBe(true)
})

it('keeps older compacted messages reachable instead of exhausting only the active model context', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  vi.mocked(api.history).mockRestore()
  vi.spyOn(api, 'request').mockImplementation(async path => {
    const url = new URL(path, 'https://fixture.test')
    const available = url.searchParams.get('include_compacted') === 'true' ? rows : rows.slice(-120)
    return page(available, Number(url.searchParams.get('offset')))
  })
  await chat.open('a', 'work')
  expect(state.hasOlder).toBe(true)
  expect(state.historyOffset).toBe(200)
  while (state.hasOlder) await chat.older()
  expect(state.messages[0]?.rowId).toBe(rows[0]!.id)
  expect(state.messages).toHaveLength(rows.length)
})

it('Load older adds twenty visible turns and advances by raw rows, not merged messages', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  await chat.open('a', 'work')
  const before = visible(state.messages)
  const offset = state.historyOffset
  const ordinary = vi.mocked(api.history).getMockImplementation()!
  vi.mocked(api.history).mockImplementation(async (id, profile, next = 0) => {
    const result = await ordinary(id, profile, next)
    if (next === offset) result.messages[result.messages.length - 1] = rows[rows.length - offset] // overlapping durable row
    return result
  })
  await chat.older()
  expect(visible(state.messages) - before).toBeGreaterThanOrEqual(20)
  expect(state.historyOffset).toBe(400)
  expect(new Set(state.messages.map(message => message.key)).size).toBe(state.messages.length)
  expect(state.messages.map(message => message.rowId)).toEqual([...state.messages.map(message => message.rowId)].sort((a, b) => a! - b!))
  expect(api.history).toHaveBeenLastCalledWith('a', 'work', 350)
})

it('keeps already-loaded older history and its raw cursor after same-chat completion recovery', async () => {
  const rows = toolHeavyRows(70)
  const { state, gateway, chat } = setup(rows)
  await chat.open('a', 'work')
  await chat.older()
  const first = state.messages[0].rowId
  const offset = state.historyOffset
  rows.push({ id: rows.length, role: 'user', content: 'New question' }, { id: rows.length + 1, role: 'assistant', content: 'New answer' })
  gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', payload: { text: 'New answer' } })
  await vi.waitFor(() => expect(state.connection).toBe('ready'))
  expect(state.messages[0].rowId).toBe(first)
  expect(state.messages.at(-1)?.text).toBe('New answer')
  expect(state.historyOffset).toBe(offset + 2)
})

it('bounds a single huge turn and leaves the next raw page available', async () => {
  const rows = Array.from({ length: 620 }, (_, id) => ({ id, role: 'tool', content: `Output ${id}` }))
  const { state, api, chat } = setup(rows)
  await chat.open('a', 'work')
  expect(api.history).toHaveBeenCalledTimes(10)
  expect(state.historyOffset).toBe(500)
  expect(state.messages).toHaveLength(500)
  expect(visible(state.messages)).toBe(1)
  expect(state.hasOlder).toBe(true)
  await chat.older()
  expect(api.history).toHaveBeenLastCalledWith('a', 'work', 600)
  expect(state.historyOffset).toBe(620)
  expect(state.messages).toHaveLength(620)
  expect(state.hasOlder).toBe(false)
})

it.each([0, 23, 50, 73])('stops at exhaustion for %i raw rows, including a full last page', async count => {
  const rows = Array.from({ length: count }, (_, id) => ({ id, role: 'tool', content: 'Output' }))
  const { state, api, chat } = setup(rows)
  await chat.open('a', 'work')
  expect(state.historyOffset).toBe(count)
  expect(state.messages).toHaveLength(count)
  expect(state.hasOlder).toBe(false)
  expect(api.history).toHaveBeenCalledTimes(Math.floor(count / 50) + 1)
})

it('keeps successful pages and a retryable raw cursor when later backfill fails', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  const ordinary = vi.mocked(api.history).getMockImplementation()!
  let failAt = 50
  vi.mocked(api.history).mockImplementation((id, profile, offset = 0) => offset === failAt ? Promise.reject(new Error('Read unavailable')) : ordinary(id, profile, offset))
  await chat.open('a', 'work')
  expect(state.connection).toBe('ready')
  expect(state.historyOffset).toBe(50)
  expect(state.messages).toHaveLength(50)
  expect(state.hasOlder).toBe(true)
  expect(state.error).toBe('Read unavailable')
  failAt = 100
  await chat.older()
  expect(state.historyOffset).toBe(100)
  expect(state.messages).toHaveLength(100)
  expect(state.olderLoading).toBe(false)
  failAt = -1
  await chat.older()
  expect(state.historyOffset).toBe(300)
  expect(state.messages).toHaveLength(300)
})

it.each(['session', 'profile'])('never merges a backfill page from a different stored %s', async field => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  vi.mocked(api.history).mockImplementation(async (_id, _profile, offset = 0) => {
    const result = page(rows, offset)
    if (offset) {
      if (field === 'session') result.session_id = 'different'
      else result.profile = 'personal'
    }
    return result
  })
  await chat.open('a', 'work')
  expect(state.selected).toBe('a')
  expect(state.profile).toBe('work')
  expect(state.messages.map(message => message.rowId)).toEqual(rows.slice(-50).map(row => row.id))
  expect(state.historyOffset).toBe(50)
  expect(state.hasOlder).toBe(true)
  expect(state.error).toContain('history changed')
  expect(api.history).toHaveBeenCalledTimes(2)
})

it('rereads the whole useful window when a turn commits during extra-page recovery', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, gateway, chat } = setup(rows)
  const pending = deferred<HistoryPage>()
  const ordinary = vi.mocked(api.history).getMockImplementation()!
  let delayed = false
  vi.mocked(api.history).mockImplementation((id, profile, offset = 0) => {
    if (offset === 50 && !delayed) { delayed = true; return pending.promise }
    return ordinary(id, profile, offset)
  })
  const opening = chat.open('a', 'work')
  await vi.waitFor(() => expect(api.history).toHaveBeenCalledTimes(2))
  rows.push({ id: 800, role: 'user', content: 'Committed question' }, { id: 801, role: 'assistant', content: 'Committed answer' })
  gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', payload: { text: 'Committed answer' } })
  pending.resolve(page(rows, 50))
  await opening
  expect(visible(state.messages)).toBeGreaterThanOrEqual(20)
  expect(state.messages.map(message => message.rowId)).toEqual(rows.slice(-200).map(row => row.id))
  expect(state.historyOffset).toBe(200)
  expect(state.messages.at(-1)?.text).toBe('Committed answer')
  expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'session.resume')).toHaveLength(2)
})

it('does not let stale Load older cleanup unlock a newer selection’s pending history', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  await chat.open('a', 'work')
  const old = deferred<HistoryPage>()
  const current = deferred<HistoryPage>()
  const ordinary = vi.mocked(api.history).getMockImplementation()!
  vi.mocked(api.history).mockImplementation((id, profile, offset = 0) => {
    if (id === 'a' && offset === 250) return old.promise
    if (id === 'b' && offset === 200) return current.promise
    return ordinary(id, profile, offset)
  })
  const older = chat.older()
  await vi.waitFor(() => expect(api.history).toHaveBeenCalledWith('a', 'work', 250))
  await chat.open('b', 'work')
  const newer = chat.older()
  await vi.waitFor(() => expect(api.history).toHaveBeenCalledWith('b', 'work', 200))
  old.resolve(page(rows, 250))
  await older
  expect(state.selected).toBe('b')
  expect(state.olderLoading).toBe(true)
  expect(state.historyOffset).toBe(200)
  current.resolve(page(rows, 200, 'b'))
  await newer
  expect(state.olderLoading).toBe(false)
  expect(state.historyOffset).toBe(400)
})

it('does not rewind the raw cursor when a backfill response repeats another offset', async () => {
  const rows = toolHeavyRows(40)
  const { state, api, chat } = setup(rows)
  vi.mocked(api.history).mockImplementation(async () => page(rows))
  await chat.open('a', 'work')
  expect(state.historyOffset).toBe(50)
  expect(state.hasOlder).toBe(true)
  expect(state.error).toContain('pagination changed')
  expect(api.history).toHaveBeenCalledTimes(2)
})

it.each(['principal', 'endpoint', 'profile', 'launchProfile', 'selection', 'dispose', 'disconnect'])('abandons deferred extra history when %s changes', async changed => {
  const rows = toolHeavyRows(40)
  const { state, api, gateway, chat } = setup(rows)
  const pending = deferred<HistoryPage>()
  vi.mocked(api.history).mockImplementation((id, profile, offset = 0) => offset ? pending.promise : Promise.resolve(page(rows, 0, id, profile)))
  const opening = chat.open('a', 'work')
  await vi.waitFor(() => expect(api.history).toHaveBeenCalledTimes(2))
  if (changed === 'selection') {
    vi.mocked(api.history).mockResolvedValueOnce(page([{ id: -1, role: 'user', content: 'Other chat' }], 0, 'b'))
    await chat.open('b', 'work')
  } else if (changed === 'dispose') chat.dispose()
  else if (changed === 'disconnect') gateway.onDisconnect(1002)
  else state[changed as 'principal' | 'endpoint' | 'profile' | 'launchProfile'] = 'replacement'
  pending.resolve(page(rows, 50))
  await opening
  expect(state.messages.map(message => message.text)).toEqual(changed === 'selection' ? ['Other chat'] : [])
  expect(api.history).toHaveBeenCalledTimes(changed === 'selection' ? 3 : 2)
  expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'session.resume')).toHaveLength(changed === 'selection' ? 1 : 0)
})
