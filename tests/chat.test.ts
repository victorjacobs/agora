import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatClient, initialState } from '../src/hermes/chat'
import { deferred } from './helpers/deferred'
import { HermesApi, HttpError } from '../src/hermes/api'
import { ConnectionLost, Gateway, RpcError } from '../src/hermes/gateway'
import type { HistoryPage, Snapshot } from '../src/hermes/types'
import { conversationTimeline } from '../src/hermes/transcript'

function history(id: string, count = 1): HistoryPage {
  return {
    session_id: id, profile: 'work', pagination: { returned: count, offset: 0, limit: 50 },
    messages: [{ id: 1, role: 'user', content: `question-${id}` }],
  }
}
function snapshot(id: string): Snapshot {
  return { session_id: `runtime-${id}`, stored_session_id: id, info: { running: false, title: id } }
}
function setup(selected = '') {
  const state = initialState()
  const api = new HermesApi()
  const gateway = new Gateway()
  const navigations: string[] = []
  vi.spyOn(api, 'request').mockResolvedValue({ auth_required: false })
  vi.spyOn(api, 'sessions').mockResolvedValue({ sessions: [{ id: 'a', profile: 'work' }, { id: 'b', profile: 'work' }], total: 2 })
  vi.spyOn(api, 'history').mockImplementation(async id => history(id))
  vi.spyOn(gateway, 'connect').mockResolvedValue()
  vi.spyOn(gateway, 'request').mockImplementation(async (method, params) => {
    if (method === 'session.active_list') return { sessions: [] }
    if (method === 'subagent.list') return { subagents: [] }
    if (method === 'model.options') return { providers: [], model: '', provider: '' }
    if (method === 'config.get') return { value: 'medium' }
    if (method === 'session.resume') return snapshot(String(params?.session_id))
    if (method === 'approval.pending') return { approvals: [] }
    if (method === 'session.create') return snapshot('new')
    if (method === 'request.answer') {
      const extra = Object.keys(params || {}).find(key => !['id', 'result', 'profile'].includes(key))
      if (extra) throw new RpcError(-32602, `invalid params for request.answer: ${extra}: Extra inputs are not permitted`)
      return { status: 'ok' }
    }
    return { status: 'streaming' }
  })
  const chat = new ChatClient(state, api, gateway, {
    origin: 'https://hermes.test', selected: () => selected, select: id => navigations.push(id),
  })
  return { state, api, gateway, chat, navigations }
}

afterEach(() => { vi.useRealTimers(); localStorage.clear() })

describe('chat recovery and session ownership', () => {
  it('awaits the opt-in creation owner before exposing a new chat in refreshed lists', async () => {
    const { chat, state, api } = setup()
    await chat.start('work')
    const prepared = deferred<void>()
    const owner = vi.fn(() => prepared.promise)
    chat.onSessionPrepared = owner
    vi.mocked(api.sessions).mockClear()
    const creation = chat.newChat()
    await vi.waitFor(() => expect(owner).toHaveBeenCalledExactlyOnceWith())
    expect(state.selected).toBe('new')
    expect(api.sessions).not.toHaveBeenCalled()
    prepared.resolve()
    await creation
    expect(api.sessions).toHaveBeenCalledOnce()
    chat.dispose()
  })

  it('rechecks prepared ownership after an uncertain model switch that may have persisted a row', async () => {
    const { chat, state, gateway } = setup()
    await chat.start('work')
    const owner = vi.fn(async () => {})
    chat.onSessionPrepared = owner
    state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['second'] }]
    const request = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params) => {
      if (method === 'config.set') throw new ConnectionLost()
      return request(method, params)
    })
    await chat.chooseModel({ model: 'second', provider: 'configured' })
    expect(owner).toHaveBeenCalledTimes(2)
    expect(state.settingsError).toMatch(/may have reached/i)
    expect(gateway.request).not.toHaveBeenCalledWith('prompt.submit', expect.anything())
    chat.dispose()
  })

  it.each(['', 'b'])('skips remembered-chat restoration on an Agent launch but preserves explicit selection %s', async selected => {
    const key = 'agora.last-chat:["https://hermes.test","work","dashboard"]'
    const saved = JSON.stringify({ id: 'a', profile: 'work' })
    localStorage.setItem(key, saved)
    const { chat, state, api } = setup(selected)
    vi.spyOn(api, 'session').mockResolvedValue({ id: 'a', profile: 'work' })
    try {
      await chat.start('work', { restoreLastChat: false })
      expect(state.selected).toBe(selected)
      expect(api.session).not.toHaveBeenCalled()
      expect(localStorage.getItem(key)).toBe(selected ? JSON.stringify({ id: selected, profile: 'work' }) : saved)
      if (!selected) {
        await chat.connect()
        expect(state.selected).toBe('')
        expect(api.history).not.toHaveBeenCalled()
      }
    } finally { chat.dispose() }
  })
  it.each(['rename', 'delete'].flatMap(method => ['principal', 'endpoint', 'profile', 'launchProfile', 'selection', 'disconnect'].map(changed => [method, changed])))('does not dispatch %s after mutation snapshot ownership changes: %s', async (method, changed) => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    const pending = deferred<unknown>()
    const request = vi.mocked(api.request).getMockImplementation()!
    vi.mocked(api.request).mockImplementation((path, options) => path.includes('/mutation-snapshot') ? pending.promise : request(path, options))
    const action = method === 'rename' ? chat.rename('New title') : chat.deleteSelected()
    await vi.waitFor(() => expect(vi.mocked(api.request).mock.calls.some(([path]) => path.includes('/mutation-snapshot'))).toBe(true))
    if (changed === 'disconnect') gateway.onDisconnect(1002)
    else if (changed === 'selection') state.selected = 'b'
    else state[changed as 'principal' | 'endpoint' | 'profile' | 'launchProfile'] += '-changed'
    state.title = 'Replacement scope title'
    state.error = ''
    pending.resolve({ session_id: 'a', exists: true, runtime_revision: 7, runtime_generation: 2 })
    await action
    expect(vi.mocked(api.request).mock.calls.filter(([, options]) => ['PATCH', 'DELETE'].includes(options?.method || ''))).toHaveLength(0)
    expect(state.title).toBe('Replacement scope title')
    expect(state.error).toBe('')
    chat.dispose()
  })

  it.each(['rename', 'delete'].flatMap(method => ['success', 'auth failure'].map(outcome => [method, outcome])))('does not settle %s into a replacement account after %s', async (method, outcome) => {
    const { chat, state, api } = setup('a')
    await chat.start('work')
    const pending = deferred<{ ok: boolean; title: string }>()
    if (method === 'rename') vi.spyOn(api, 'rename').mockImplementation(() => pending.promise)
    else vi.spyOn(api, 'delete').mockImplementation(() => pending.promise)
    const action = method === 'rename' ? chat.rename('New title') : chat.deleteSelected()
    state.principal = 'replacement'
    state.selected = 'b'
    state.title = 'Replacement scope title'
    state.error = 'Replacement status'
    if (outcome === 'success') pending.resolve({ ok: true, title: 'Old scope title' })
    else pending.reject(new HttpError(401, 'Old scope expired'))
    await action
    expect(state.selected).toBe('b')
    expect(state.title).toBe('Replacement scope title')
    expect(state.error).toBe('Replacement status')
    expect(state.connection).toBe('ready')
    chat.dispose()
  })

  it.each(['principal', 'endpoint', 'profile'])('quarantines an isolated client before any history or resume when its verified %s changes', async changed => {
    const { state, api, gateway } = setup()
    let principal = 'alice', endpoint = 'https://hermes.test'
    vi.mocked(api.request).mockImplementation(async path => {
      if (path === '/api/agora/connection') return { mode: 'local', endpoint }
      if (path === '/api/status') return { auth_required: true }
      if (path === '/api/auth/me') return { provider: 'oidc', user_id: principal }
      return {}
    })
    const scope = { endpoint, principal: JSON.stringify(['oidc', 'alice', '']), profile: 'work' }
    const isolated = new ChatClient(state, api, gateway, { origin: 'https://hermes.test', selected: () => '', select: () => {} }, { isolated: true, expectedScope: scope })
    await isolated.start('work'); await isolated.open('a', 'work')
    state.draft = 'Alice retained draft'
    vi.mocked(api.history).mockClear(); vi.mocked(gateway.request).mockClear(); vi.mocked(gateway.connect).mockClear()
    if (changed === 'principal') principal = 'bob'
    if (changed === 'endpoint') endpoint = 'https://different.test'
    if (changed === 'profile') await isolated.start('other')
    else await isolated.connect()
    expect(api.history).not.toHaveBeenCalled()
    expect(gateway.connect).not.toHaveBeenCalled()
    expect(gateway.request).not.toHaveBeenCalled()
    expect(state.connection).toBe('expired')
    expect(state.principal).not.toBe(JSON.stringify(['oidc', 'bob', '']))
    state.draft = 'Must never send'
    await isolated.send(); await isolated.stop(); await isolated.open('a', 'work')
    expect(gateway.request).not.toHaveBeenCalled()
    expect(api.history).not.toHaveBeenCalled()
    isolated.dispose()
  })
  it('treats a malformed Agent submit acknowledgement as unknown and retains the draft without replay', async () => {
    const { state, api, gateway } = setup()
    const isolated = new ChatClient(state, api, gateway, { origin: 'https://hermes.test', selected: () => '', select: () => {} }, { isolated: true })
    await isolated.start('work'); await isolated.newChat()
    const request = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params) => method === 'prompt.submit' ? null : request(method, params))
    state.draft = 'Keep this uncertain root'
    await isolated.send()
    expect(state.submission).toBe('unknown')
    expect(state.draft).toBe('Keep this uncertain root')
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
    isolated.dispose()
  })
  it('isolates an Agent controller from classic last-chat storage and catalog reads', async () => {
    const { state, api, gateway } = setup()
    localStorage.setItem('agora.last-chat:["https://hermes.test","work","dashboard"]', JSON.stringify({ id: 'a', profile: 'work' }))
    const isolated = new ChatClient(state, api, gateway, { origin: 'https://hermes.test', selected: () => '', select: () => {} }, { isolated: true })
    await isolated.start('work')
    expect(state.selected).toBe('')
    expect(api.sessions).not.toHaveBeenCalled()
    await isolated.newChat()
    state.draft = 'Independent root'
    await isolated.send()
    expect(state.submission).toBe('accepted')
    expect(JSON.parse(localStorage.getItem('agora.last-chat:["https://hermes.test","work","dashboard"]')!).id).toBe('a')
    isolated.dispose()
  })
  it('does not guess a same-origin pin scope when bridge discovery fails transiently', async () => {
    const { chat, api, state } = setup()
    vi.mocked(api.request).mockImplementation(async path => {
      if (path === '/api/agora/connection') throw new HttpError(503, 'Bridge unavailable')
      return { auth_required: false }
    })
    await chat.start('work')
    expect(state.endpoint).toBe('')
    vi.mocked(api.request).mockImplementation(async path => {
      if (path === '/api/agora/connection') return { mode: 'local', endpoint: 'https://actual.test' }
      return { auth_required: false }
    })
    await chat.connect()
    expect(state.endpoint).toBe('https://actual.test')
    chat.dispose()
  })
  it('lets reconnect own list loading while an obsolete request settles', async () => {
    const { chat, api, state } = setup()
    await chat.start('work')
    const obsolete = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    const replacement = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    vi.mocked(api.sessions).mockClear().mockImplementationOnce(() => obsolete.promise).mockImplementationOnce(() => replacement.promise)
    const oldRefresh = chat.refreshSessions(true)
    const reconnect = chat.connect()
    await vi.waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2))
    expect(state.listLoading).toBe(true)
    expect(state.listMoreLoading).toBe(false)
    obsolete.reject(new HttpError(401, 'Obsolete account expired'))
    await oldRefresh
    expect(state.listLoading).toBe(true)
    expect(state.connection).toBe('recovering')
    replacement.resolve({ sessions: [{ id: 'replacement', profile: 'work' }], offset: 0, limit: 20, total: 1 })
    await reconnect
    expect(state.sessions.map(row => row.id)).toEqual(['replacement'])
    expect(state.listLoading).toBe(false)
    expect(state.connection).toBe('ready')
    chat.dispose()
  })

  it.each(['principal', 'endpoint', 'launchProfile'] as const)('rejects list settlement and cleanup from the old %s', async field => {
    const { chat, api, state } = setup()
    await chat.start('work')
    const obsolete = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    const replacement = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    vi.mocked(api.sessions).mockClear().mockImplementationOnce(() => obsolete.promise).mockImplementationOnce(() => replacement.promise)
    const oldRefresh = chat.refreshSessions(true)
    state[field] += '-replacement'
    const newRefresh = chat.refreshSessions()
    expect(api.sessions).toHaveBeenCalledTimes(2)
    obsolete.resolve({ sessions: [{ id: 'obsolete', profile: 'work' }], offset: 20, limit: 20, total: 41 })
    await oldRefresh
    expect(state.sessions.map(row => row.id)).toEqual(['a', 'b'])
    expect(state.listLoading).toBe(true)
    replacement.resolve({ sessions: [{ id: 'replacement', profile: 'work' }], offset: 0, limit: 20, total: 1 })
    await newRefresh
    expect(state.sessions.map(row => row.id)).toEqual(['replacement'])
    expect(state.listLoading).toBe(false)
    chat.dispose()
  })

  it('refreshes the loaded server window without resetting pagination', async () => {
    const { chat, api, state } = setup()
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `recent-${i}`, profile: 'work', title: `Chat ${i}` }))
    vi.mocked(api.sessions).mockImplementation(async (_profile, offset = 0) => ({ sessions: rows.slice(offset, offset + 20), total: rows.length, offset, limit: 20 }))
    await chat.refreshSessions()
    await chat.refreshSessions(true)
    const pending = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    vi.mocked(api.sessions).mockImplementationOnce(() => pending.promise)
    const refreshing = chat.refreshSessions()
    expect(state.listMoreLoading).toBe(false)
    expect(state.sessions).toHaveLength(40)
    pending.resolve({ sessions: rows.slice(0, 20).map(row => ({ ...row, title: 'Updated title' })), total: 60, offset: 0, limit: 20 })
    await refreshing
    expect(state.sessions).toHaveLength(40)
    expect(state.sessions[0]?.title).toBe('Updated title')
    expect(state.sessionsOffset).toBe(40)
    await chat.refreshSessions(true)
    expect(api.sessions).toHaveBeenLastCalledWith(undefined, 40)
    chat.dispose()
  })

  it('queues an explicit next page behind a quiet refresh instead of dropping the click', async () => {
    const { chat, api, state } = setup()
    await chat.start('work')
    const page = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    vi.mocked(api.sessions).mockClear().mockImplementationOnce(() => page.promise)
    const refreshing = chat.refreshSessions()
    const more = chat.refreshSessions(true)
    expect(state.listMoreLoading).toBe(true)
    page.resolve({ sessions: [{ id: 'first', profile: 'work' }], offset: 0, limit: 20, total: 60 })
    await refreshing; await more
    expect(api.sessions).toHaveBeenLastCalledWith('work', 20)
    expect(state.listMoreLoading).toBe(false)
    chat.dispose()
  })

  it('cancels a queued next page when the owning client is disposed', async () => {
    const { chat, api, state } = setup()
    await chat.start('work')
    const page = deferred<Awaited<ReturnType<HermesApi['sessions']>>>()
    vi.mocked(api.sessions).mockClear().mockImplementationOnce(() => page.promise)
    const refreshing = chat.refreshSessions()
    const more = chat.refreshSessions(true)
    chat.dispose()
    await more
    expect(state.listMoreLoading).toBe(false)
    page.resolve({ sessions: [], offset: 0, limit: 20, total: 0 })
    await refreshing
    expect(api.sessions).toHaveBeenCalledOnce()
  })

  it('advances the server window rather than counting native pin backfill', async () => {
    const { chat, api, state } = setup()
    const recent = Array.from({ length: 20 }, (_, i) => ({ id: `recent-${i}`, profile: 'work' }))
    const pinned = { id: 'archived-pin', profile: 'work', pinned: true }
    vi.mocked(api.sessions).mockResolvedValueOnce({ sessions: [...recent, pinned], total: 21, offset: 0, limit: 20 })
    await chat.refreshSessions()
    expect(state.sessions).toHaveLength(21)
    expect(state.sessionsOffset < state.total).toBe(true)
    vi.mocked(api.sessions).mockResolvedValueOnce({ sessions: [recent[0]!, pinned], total: 61, offset: 20, limit: 20 })
    await chat.refreshSessions(true)
    expect(api.sessions).toHaveBeenLastCalledWith(undefined, 20)
    await chat.refreshSessions(true)
    expect(api.sessions).toHaveBeenLastCalledWith(undefined, 40)
    chat.dispose()
  })
  it('inserts another client’s prompt before live output without replacing the stream', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    const delayed = deferred<HistoryPage>()
    vi.mocked(api.history).mockReturnValueOnce(delayed.promise)
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', seq: 2, payload: { text: 'Looking into it.' } })
    gateway.onEvent({ type: 'tool.start', session_id: 'runtime-a', seq: 3, payload: { tool_id: 'check', name: 'search' } })
    delayed.resolve({ ...history('a'), messages: [
      { id: 1, role: 'user', content: 'question-a' },
      { id: 2, role: 'user', content: 'From another client\n@image:/tmp/example.png' },
    ] })
    await vi.waitFor(() => expect(state.messages.filter(message => message.role === 'user')).toHaveLength(2))
    expect(state.messages[1]).toMatchObject({ rowId: 2, text: 'From another client', images: ['/tmp/example.png'] })
    expect(state.messages[2]).toMatchObject({ role: 'assistant', text: 'Looking into it.' })
    expect(state.messages[3].tool?.id).toBe('check')
    expect(state.running).toBe(true)
    expect(api.history).toHaveBeenLastCalledWith('a', 'work')
    chat.dispose()
  })

  it('timestamps live prompts and the first assistant phase immediately, then reconciles saved server times', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      state.draft = 'Timestamp this new question'
      await chat.send()
      const local = state.messages.at(-1)!
      expect(local.timestamp).toBe(now / 1000)
      expect(state.messages[0]!.timestamp).toBeUndefined()
      const savedPrompt = deferred<HistoryPage>()
      vi.mocked(api.history).mockReturnValueOnce(savedPrompt.promise)
      clock.mockReturnValue(now + 1000)
      gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
      expect(state.messages.at(-1)?.timestamp).toBe((now + 1000) / 1000)
      gateway.onEvent({ type: 'tool.start', session_id: 'runtime-a', seq: 2, payload: { tool_id: 'check', name: 'read_file' } })
      const turn = conversationTimeline(state.messages, [], true).at(-1)!
      expect(turn.kind === 'turn' && turn.turn.blocks.some(block => block.kind === 'text' && block.message.timestamp === (now + 1000) / 1000)).toBe(true)
      clock.mockReturnValue(now + 2000)
      gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', seq: 3, payload: { text: 'Checking the files.' } })
      expect(state.messages.at(-1)?.timestamp).toBe((now + 2000) / 1000)
      const user = { id: 2, role: 'user', content: 'Timestamp this new question', timestamp: (now - 500) / 1000 }
      savedPrompt.resolve({ ...history('a'), messages: [user] })
      await vi.waitFor(() => expect(local.rowId).toBe(2))
      expect(local.timestamp).toBe(user.timestamp)
      vi.mocked(api.history).mockResolvedValue({ ...history('a', 3), messages: [history('a').messages[0]!, user, { id: 3, role: 'assistant', content: 'Checking the files.', timestamp: (now + 700) / 1000 }] })
      gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 4, payload: { text: 'Checking the files.' } })
      await vi.waitFor(() => expect(state.messages.some(message => message.rowId === 3)).toBe(true))
      expect(state.messages.find(message => message.rowId === 3)?.timestamp).toBe((now + 700) / 1000)
      expect(state.messages.find(message => message.rowId === 1)?.timestamp).toBeUndefined()
    } finally { clock.mockRestore(); chat.dispose() }
  })

  it.each(['reasoning.delta', 'message.delta', 'message.interim'])('timestamps an assistant first received through %s without a start event', async type => {
    const { chat, state, gateway } = setup('a')
    await chat.start('work')
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      gateway.onEvent({ type, session_id: 'runtime-a', seq: 1, payload: { text: 'New live content' } })
      expect(state.messages.filter(message => message.role === 'assistant').every(message => message.timestamp === now / 1000)).toBe(true)
      expect(state.messages.some(message => message.role === 'assistant')).toBe(true)
    } finally { clock.mockRestore(); chat.dispose() }
  })

  it('reconciles a local prompt echo without adding another bubble or losing image previews', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    state.draft = 'Same question'
    await chat.send()
    const local = state.messages.at(-1)!
    local.images = ['data:image/png;base64,aGVsbG8=']
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [{ id: 2, role: 'user', content: 'Same question' }] })
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    await vi.waitFor(() => expect(local.rowId).toBe(2))
    expect(state.messages.filter(message => message.text === 'Same question')).toHaveLength(1)
    expect(local.images).toEqual(['data:image/png;base64,aGVsbG8='])
    chat.dispose()
  })

  it('keeps identical prompts from distinct turns and ignores duplicate turn-start events', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [{ id: 2, role: 'user', content: 'question-a' }] })
    const event = { type: 'message.start', session_id: 'runtime-a', seq: 1 }
    gateway.onEvent(event)
    gateway.onEvent(event)
    await vi.waitFor(() => expect(state.messages.filter(message => message.role === 'user')).toHaveLength(2))
    expect(state.messages.filter(message => message.role === 'assistant')).toHaveLength(1)
    chat.dispose()
  })

  it('recovers a timestamped ordinary prompt once when history and inflight serialize absent display kinds differently', async () => {
    const { chat, state, api, gateway } = setup('a')
    vi.mocked(api.history).mockResolvedValue({ ...history('a'), messages: [
      { id: 1, role: 'user', content: 'Check the fixture status.', timestamp: 100, display_kind: null, display_metadata: null },
    ] })
    const request = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params) => method === 'session.resume' ? {
      ...snapshot('a'), running: true, inflight: { user: 'Check the fixture status.', assistant: '' },
    } : request(method, params))
    try {
      await chat.start('work')
      expect(state.messages.filter(message => message.role === 'user')).toEqual([
        expect.objectContaining({ key: 'row-1', rowId: 1, timestamp: 100, text: 'Check the fixture status.', kind: undefined }),
      ])
      gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
      gateway.onEvent({ type: 'reasoning.delta', session_id: 'runtime-a', seq: 2, payload: { text: 'Inspect the fixture.' } })
      await Promise.resolve(); await Promise.resolve()
      expect(state.messages.filter(message => message.role === 'user')).toHaveLength(1)
      expect(state.messages.at(-1)?.reasoning?.text).toBe('Inspect the fixture.')
      expect(state.running).toBe(true)
    } finally { chat.dispose() }
  })

  it('discards a delayed external prompt after switching conversations', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    const delayed = deferred<HistoryPage>()
    vi.mocked(api.history).mockReturnValueOnce(delayed.promise)
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    await chat.open('b', 'work')
    delayed.resolve({ ...history('a'), messages: [{ id: 2, role: 'user', content: 'Wrong conversation' }] })
    await Promise.resolve()
    expect(state.messages.map(message => message.text)).toEqual(['question-b'])
    chat.dispose()
  })

  it.each(['hidden', 'internal_notification'])('does not render %s incoming prompts or duplicate a persisted prompt', async kind => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [
      { id: 1, role: 'user', content: 'question-a' },
      { id: 2, role: 'user', content: 'Internal wake-up', display_kind: kind },
    ] })
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    await Promise.resolve()
    expect(state.error).toBe('')
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 2 })
    await Promise.resolve()
    expect(state.messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(['question-a'])
    chat.dispose()
  })

  it('keeps streamed output and exposes incoming prompt sync failures', async () => {
    const { chat, state, api, gateway } = setup('a')
    await chat.start('work')
    vi.mocked(api.history).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', seq: 2, payload: { text: 'Still streaming' } })
    await vi.waitFor(() => expect(state.error).toContain('Could not sync the incoming message'))
    expect(state.messages.at(-1)?.text).toBe('Still streaming')
    expect(state.connection).toBe('ready')
    expect(state.running).toBe(true)
    chat.dispose()
  })

  it('steers through the dedicated RPC without interrupting or submitting another prompt', async () => {
    const { chat, state, gateway } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.steer' ? Promise.resolve({ status: 'queued' }) : ordinary(method, params, timeout))
    state.running = true
    state.draft = 'Check the logs first'
    const beforeSteer = Date.now() / 1000
    expect(chat.canSend()).toBe(false)
    expect(chat.canSteer()).toBe(true)
    await chat.steer()
    expect(gateway.request).toHaveBeenCalledWith('session.steer', { session_id: 'runtime-a', profile: 'work', text: 'Check the logs first' })
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => ['prompt.submit', 'session.interrupt'].includes(method))).toBe(false)
    expect(state.running).toBe(true)
    expect(state.draft).toBe('')
    expect(state.messages.at(-1)).toMatchObject({ role: 'user', kind: 'steer', text: 'Check the logs first' })
    expect(state.messages.at(-1)?.timestamp).toBeGreaterThanOrEqual(beforeSteer)
    expect(state.messages.at(-1)?.timestamp).toBeLessThanOrEqual(Date.now() / 1000)
    chat.dispose()
  })
  it('retains rejected steering and never falls back to another prompt', async () => {
    const { chat, state, gateway } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.steer' ? Promise.resolve({ status: 'rejected' }) : ordinary(method, params, timeout))
    state.running = true; state.draft = 'Guidance'
    await chat.steer()
    expect(state.draft).toBe('Guidance')
    expect(state.error).toContain('did not accept')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    state.compressing = true
    expect(chat.canSteer()).toBe(false)
    state.compressing = false; state.images = [{ id: 'image', name: 'image.png', dataUrl: 'data:image/png;base64,YQ==' }]
    expect(chat.canSteer()).toBe(false)
    chat.dispose()
  })
  it('does not apply a delayed steer acknowledgement to another chat or erase newer drafts', async () => {
    const { chat, state, gateway } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.steer' ? slow.promise : ordinary(method, params, timeout))
    state.running = true; state.draft = 'Guidance'
    const steering = chat.steer()
    state.draft = 'Newer draft'
    await chat.open('b', 'work')
    state.draft = 'Other chat draft'
    slow.resolve({ status: 'queued' })
    await steering
    expect(state.draft).toBe('Other chat draft')
    expect(state.messages.some(message => message.kind === 'steer')).toBe(false)
    await chat.open('a', 'work')
    expect(state.draft).toBe('Newer draft')
    chat.dispose()
  })
  it('retains an uncertain steer without retrying it after reconnect', async () => {
    const { chat, state, gateway } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.steer' ? Promise.reject(new ConnectionLost()) : ordinary(method, params, timeout))
    state.running = true; state.draft = 'Guidance'
    await chat.steer()
    expect(state.uncertain).toBe(true)
    expect(state.draft).toBe('Guidance')
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'session.steer')).toHaveLength(1)
    expect(chat.canSteer()).toBe(false)
    chat.dispose()
  })

  it('reports successful completed replies once, including the selected chat, without reporting stopped turns or subagents', async () => {
    const { chat, gateway } = setup('a')
    await chat.start('work')
    const reply = vi.fn()
    chat.onReply = reply
    gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 1, payload: {} })
    gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 1, payload: {} })
    expect(reply).toHaveBeenCalledExactlyOnceWith({ id: 'a', profile: 'work' })
    gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 2, payload: { status: 'interrupted' } })
    gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 3, payload: { error: 'Failure' } })
    gateway.onEvent({ type: 'background.complete', session_id: 'runtime-a', seq: 4, payload: {} })
    gateway.onEvent({ type: 'message.complete', session_id: 'unknown', seq: 5, payload: {} })
    expect(reply).toHaveBeenCalledTimes(1)
    chat.dispose()
    gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', seq: 6, payload: {} })
    expect(reply).toHaveBeenCalledTimes(1)
  })

  it('uploads image bytes before submitting an image-only prompt and shows the image in the user message', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'image.attach_bytes'
      ? Promise.resolve({ attached: true, path: '/uploads/one.png' }) : ordinary(method, params, timeout))
    state.images = [{ id: 'one', name: 'one.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }]
    expect(chat.canSend()).toBe(true)
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('image.attach_bytes', { session_id: 'runtime-a', profile: 'work', filename: 'one.png', content_base64: 'aGVsbG8=' }, 60_000)
    expect(gateway.request).toHaveBeenCalledWith('prompt.submit', { session_id: 'runtime-a', profile: 'work', text: '' })
    const calls = vi.mocked(gateway.request).mock.calls.map(([method]) => method)
    expect(calls.indexOf('image.attach_bytes')).toBeLessThan(calls.indexOf('prompt.submit'))
    expect(state.messages.at(-1)?.images).toEqual(['data:image/png;base64,aGVsbG8='])
    expect(state.images).toEqual([])
    chat.dispose()
  })

  it('uploads a PDF through file.attach before submitting its reference without treating it as an image', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'file.attach'
      ? Promise.resolve({ attached: true, path: '/attachments/review notes.pdf', ref_text: '@file:`relative/review notes.pdf`' }) : ordinary(method, params, timeout))
    const dataUrl = 'data:application/pdf;base64,JVBERi0xLjc='
    state.images = [{ id: 'pdf', name: 'review notes.pdf', dataUrl }]
    state.draft = 'Review this'
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('file.attach', { session_id: 'runtime-a', profile: 'work', name: 'review notes.pdf', data_url: dataUrl }, 60_000)
    expect(gateway.request).toHaveBeenCalledWith('prompt.submit', { session_id: 'runtime-a', profile: 'work', text: 'Review this\n@file:`/attachments/review notes.pdf`' })
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'image.attach_bytes')).toBe(false)
    expect(state.messages.at(-1)).toMatchObject({ text: 'Review this\n@file:`/attachments/review notes.pdf`' })
    expect(state.messages.at(-1)?.images).toBeUndefined()
    expect(state.images).toEqual([])
    chat.dispose()
  })

  it.each(['unsupported', 'disconnected', 'malformed'] as const)('retains the PDF and draft without submitting or automatically retrying after %s upload', async mode => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => {
      if (method === 'file.attach') {
        if (mode === 'unsupported') return Promise.reject(new RpcError(-32601, 'Unknown method: file.attach'))
        if (mode === 'disconnected') return Promise.reject(new ConnectionLost())
        return Promise.resolve({ attached: true, path: 'javascript:unsafe.pdf' })
      }
      return ordinary(method, params, timeout)
    })
    state.draft = 'Keep this draft'
    state.images = [{ id: 'pdf', name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjc=' }]
    await chat.send()
    expect(state.draft).toBe('Keep this draft')
    expect(state.images).toHaveLength(1)
    expect(state.error).toBeTruthy()
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'file.attach')).toHaveLength(1)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    expect(state.uncertain).toBe(false)
    expect(state.submission).toBe('rejected')
    if (mode === 'disconnected') expect(state.error).toContain('message was not sent')
    chat.dispose()
  })

  it('keeps an ambiguous submitted PDF prompt quarantined without resending', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => {
      if (method === 'file.attach') return Promise.resolve({ attached: true, path: '/attachments/notes.pdf' })
      if (method === 'prompt.submit') return Promise.reject(new ConnectionLost())
      return ordinary(method, params, timeout)
    })
    state.images = [{ id: 'pdf', name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjc=' }]
    await chat.send()
    expect(state.submission).toBe('unknown')
    expect(state.uncertain).toBe(true)
    expect(state.images).toHaveLength(1)
    await chat.send()
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
    chat.dispose()
  })

  it('does not submit a delayed PDF to a replacement chat or clear either chat draft', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const upload = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'file.attach' ? upload.promise : ordinary(method, params, timeout))
    state.images = [{ id: 'pdf', name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjc=' }]
    state.draft = 'Old draft'
    const sending = chat.send()
    await chat.open('b', 'work')
    state.draft = 'New draft'
    upload.resolve({ attached: true, path: '/attachments/notes.pdf' })
    await sending
    expect(state.draft).toBe('New draft')
    expect(state.images).toEqual([])
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'image.detach')).toBe(false)
    await chat.open('a', 'work')
    expect(state.draft).toBe('Old draft')
    expect(state.images).toHaveLength(1)
    chat.dispose()
  })

  it('cleans up partially uploaded images after a known failure without sending the prompt', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let uploads = 0
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => {
      if (method === 'image.attach_bytes') return ++uploads === 1 ? Promise.resolve({ attached: true, path: '/uploads/one.png' }) : Promise.reject(new RpcError(4016, 'Unsupported image'))
      return ordinary(method, params, timeout)
    })
    state.images = ['one', 'two'].map(id => ({ id, name: id + '.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }))
    state.draft = 'Inspect these'
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('image.detach', { session_id: 'runtime-a', profile: 'work', path: '/uploads/one.png' })
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    expect(state.images).toHaveLength(2)
    expect(state.draft).toBe('Inspect these')
    expect(state.error).toBe('Unsupported image')
    expect(state.sending).toBe(false)
    chat.dispose()
  })

  it('does not send an uploaded image after switching chats and keeps local image drafts separate', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'image.attach_bytes' ? slow.promise : ordinary(method, params, timeout))
    state.images = [{ id: 'one', name: 'one.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }]
    const sending = chat.send()
    await chat.open('b', 'work')
    expect(state.images).toEqual([])
    slow.resolve({ attached: true, path: '/uploads/one.png' })
    await sending
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    expect(gateway.request).toHaveBeenCalledWith('image.detach', { session_id: 'runtime-a', profile: 'work', path: '/uploads/one.png' })
    await chat.open('a', 'work')
    expect(state.images).toHaveLength(1)
    chat.dispose()
  })

  it('blocks sending when an image upload response cannot identify its queued path', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'image.attach_bytes' ? Promise.resolve({ attached: true }) : ordinary(method, params, timeout))
    state.images = [{ id: 'one', name: 'one.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }]
    await chat.send()
    expect(state.uncertain).toBe(true)
    expect(chat.canSend()).toBe(false)
    expect(state.error).toContain('did not confirm')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    chat.dispose()
  })

  it('blocks resending after an ambiguous image upload and never submits a prompt silently', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'image.attach_bytes' ? Promise.reject(new ConnectionLost()) : ordinary(method, params, timeout))
    state.images = [{ id: 'one', name: 'one.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }]
    await chat.send()
    expect(state.uncertain).toBe(true)
    expect(chat.canSend()).toBe(false)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    chat.dispose()
  })

  it('streams reasoning separately from replies and keeps it through completion recovery and session switches', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const emit = (type: string, payload: Record<string, unknown>, session_id = 'runtime-a') => gateway.onEvent({ type, payload, session_id })
    emit('reasoning.delta', { text: 'Wrong chat' }, 'runtime-b')
    expect(state.messages.some(message => message.reasoning)).toBe(false)
    emit('message.start', {})
    emit('reasoning.delta', { text: 'Check' })
    emit('reasoning.delta', { text: ' ' })
    emit('reasoning.delta', { text: 'the files.' })
    expect(state.messages.at(-1)?.reasoning).toEqual({ text: 'Check the files.', active: true })
    expect(state.messages.at(-1)?.text).toBe('')
    emit('message.delta', { text: 'The answer' })
    expect(state.messages.at(-1)?.reasoning?.active).toBe(false)
    expect(state.messages.at(-1)?.text).toBe('The answer')
    emit('message.complete', {})
    await vi.waitFor(() => expect(state.connection).toBe('ready'))
    expect(state.messages.some(message => message.reasoning?.text === 'Check the files.')).toBe(true)
    await chat.open('b', 'work')
    expect(state.messages.some(message => message.reasoning)).toBe(false)
    await chat.open('a', 'work')
    expect(state.messages.find(message => message.reasoning)?.reasoning).toEqual({ text: 'Check the files.', active: false })
    chat.dispose()
  })

  it('keeps a completed reasoning notice separate when it arrives after reply streaming', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const emit = (type: string, text: string) => gateway.onEvent({ type, session_id: 'runtime-a', payload: { text } })
    emit('reasoning.delta', 'Consider the options.')
    emit('message.delta', 'Final answer.')
    emit('reasoning.available', 'Consider the options.\n\nFinal answer.')
    expect(state.messages.at(-1)?.text).toBe('Final answer.')
    expect(state.messages.at(-1)?.reasoning).toEqual({ text: 'Consider the options.', active: false })
    expect(state.messages.filter(message => message.reasoning)).toHaveLength(1)
    emit('reasoning.available', 'Final answer.')
    expect(state.messages.at(-1)?.reasoning?.text).toBe('Consider the options.')
    chat.dispose()
  })

  it('handles completed reasoning blocks and stops their spinner on tools, errors, or disconnect', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const emit = (type: string, payload: Record<string, unknown>) => gateway.onEvent({ type, payload, session_id: 'runtime-a' })
    emit('reasoning.delta', { text: 'Consider options' })
    emit('reasoning.available', { text: 'Consider options carefully' })
    expect(state.messages.at(-1)?.reasoning).toEqual({ text: 'Consider options carefully', active: false })
    emit('reasoning.available', { text: 'Consider options carefully' })
    expect(state.messages.at(-1)?.reasoning?.text).toBe('Consider options carefully')
    emit('thinking.delta', { text: 'Waiting for the provider' })
    expect(state.activity).toBe('Waiting for the provider')
    expect(state.messages.at(-1)?.reasoning?.text).not.toContain('Waiting')
    emit('reasoning.delta', { text: '.' })
    emit('tool.start', { tool_id: 'one', name: 'terminal' })
    expect(state.messages.find(message => message.reasoning)?.reasoning?.active).toBe(false)
    emit('reasoning.delta', { text: 'Next step' })
    emit('error', { message: 'Provider failed' })
    expect(state.messages.at(-1)?.reasoning?.active).toBe(false)
    emit('reasoning.delta', { text: 'More' })
    gateway.onDisconnect(1006)
    expect(state.messages.at(-1)?.reasoning?.active).toBe(false)
    chat.dispose()
  })

  it('tracks compression for the selected runtime through heartbeats and completion', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const emit = (kind: string, text: string, session_id = 'runtime-a') => gateway.onEvent({ type: 'status.update', session_id, payload: { kind, text } })
    emit('compacting', 'Compacting another chat', 'runtime-b')
    expect(state.compressing).toBe(false)
    emit('compacting', 'Compacting context')
    expect(state.compressing).toBe(true)
    expect(state.running).toBe(false)
    expect(chat.canSend()).toBe(false)
    emit('heartbeat', 'Still working')
    expect(state.compressionDetail).toBe('Compacting context')
    emit('compacted', 'Context compaction complete')
    expect(state.compressing).toBe(false)
    state.draft = 'Next question'
    expect(chat.canSend()).toBe(true)
    emit('compressing', 'Compressing messages')
    gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', payload: { text: 'Continuing' } })
    expect(state.compressing).toBe(false)
    emit('compacting', 'Compacting context')
    await chat.open('b', 'work')
    expect(state.compressing).toBe(false)
    emit('compacting', 'Late status for A')
    expect(state.compressing).toBe(false)
    chat.dispose()
  })

  it('shows manual compression while awaiting the RPC and keeps pending work until ready', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec' ? slow.promise : ordinary(method, params, timeout))
    state.draft = '/compress'
    const sending = chat.send()
    expect(state.compressing).toBe(true)
    slow.resolve({ type: 'exec', status: 'pending', output: 'Compression running on compute host' })
    await sending
    expect(state.compressing).toBe(true)
    expect(state.sending).toBe(false)
    gateway.onEvent({ type: 'status.update', session_id: 'runtime-a', payload: { kind: 'ready', text: '' } })
    expect(state.compressing).toBe(false)
    state.draft = 'Next question'
    expect(chat.canSend()).toBe(true)
    chat.dispose()
  })

  it('does not resurrect compression when completion arrives before a pending RPC result', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec' ? slow.promise : ordinary(method, params, timeout))
    state.draft = '/compress'
    const sending = chat.send()
    gateway.onEvent({ type: 'status.update', session_id: 'runtime-a', payload: { kind: 'compacted', text: 'Complete' } })
    slow.resolve({ type: 'exec', status: 'pending', output: 'Started' })
    await sending
    expect(state.compressing).toBe(false)
    chat.dispose()
  })

  it('clears compression after a failed command or connection loss', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec' ? Promise.reject(new RpcError(5030, 'Compression failed')) : ordinary(method, params, timeout))
    state.draft = '/compress'
    await chat.send()
    expect(state.compressing).toBe(false)
    expect(state.error).toBe('Compression failed')
    gateway.onEvent({ type: 'status.update', session_id: 'runtime-a', payload: { kind: 'compacting', text: 'Compacting context' } })
    gateway.onDisconnect(1006)
    expect(state.compressing).toBe(false)
    chat.dispose()
  })

  it('runs commands without an agent turn and shows escaped output in the transcript', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec'
      ? Promise.resolve({ output: '<img src=x> Help text' }) : ordinary(method, params, timeout))
    state.draft = '/help'
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('slash.exec', { session_id: 'runtime-a', profile: 'work', command: 'help' }, 300_000)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    expect(state.messages.at(-1)).toMatchObject({ kind: 'slash_command', name: '/help', text: '<img src=x> Help text' })
    expect(state.draft).toBe('')
    expect(state.running).toBe(false)
    await chat.open('b', 'work')
    expect(state.messages.some(row => row.kind === 'slash_command')).toBe(false)
    await chat.open('a', 'work')
    expect(state.messages.at(-1)?.kind).toBe('slash_command')
    chat.dispose()
  })

  it('submits command prompts once, hides expanded scaffolding, and prefills undo without submitting', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let result = { type: 'skill', message: 'Private expanded skill instructions' }
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec'
      ? Promise.resolve(result) : ordinary(method, params, timeout))
    state.draft = '/my-skill fix things'
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('prompt.submit', { session_id: 'runtime-a', profile: 'work', text: 'Private expanded skill instructions' })
    expect(state.messages.at(-1)?.text).toBe('/my-skill fix things')
    expect(state.draft).toBe('')
    state.running = false
    result = { type: 'prefill', message: 'Previous editable prompt' }
    state.draft = '/undo'
    await chat.send()
    expect(state.draft).toBe('Previous editable prompt')
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
    chat.dispose()
  })

  it('keeps failed commands out of ordinary prompts and blocks retries after an ambiguous failure', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let error: Error = new RpcError(4011, 'Unknown command')
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec'
      ? Promise.reject(error) : ordinary(method, params, timeout))
    state.draft = '/missing'
    await chat.send()
    expect(state.error).toBe('Unknown command')
    expect(state.draft).toBe('/missing')
    expect(state.running).toBe(false)
    error = new ConnectionLost()
    await chat.send()
    expect(state.uncertain).toBe(true)
    expect(chat.canSend()).toBe(false)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'command.dispatch' || method === 'prompt.submit')).toBe(false)
    chat.dispose()
  })

  it('does not apply a delayed command directive to a different conversation', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec' ? slow.promise : ordinary(method, params, timeout))
    state.draft = '/plan changes'
    const sending = chat.send()
    await chat.open('b', 'work')
    state.draft = 'Draft in B'
    slow.resolve({ type: 'send', message: 'Wrong conversation' })
    await sending
    expect(state.draft).toBe('Draft in B')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    chat.dispose()
  })

  it('keeps a newer draft when a prefill response arrives', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const slow = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'slash.exec' ? slow.promise : ordinary(method, params, timeout))
    state.draft = '/undo'
    const sending = chat.send()
    state.draft = 'Newer draft'
    slow.resolve({ type: 'prefill', message: 'Old text to edit' })
    await sending
    expect(state.draft).toBe('Newer draft')
    expect(state.messages.at(-1)?.text).toContain('Old text to edit')
    chat.dispose()
  })

  it('receives live approval events, isolates sessions, and answers the exact queue entry', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const approval = { request_id: 'command-one', command: 'rm -rf build', description: 'Deletes files', choices: ['once', 'deny'] }
    gateway.onEvent({ type: 'approval.request', session_id: 'runtime-b', payload: approval })
    expect(state.approvals).toEqual([])
    gateway.onEvent({ type: 'approval.request', session_id: 'runtime-a', payload: approval })
    gateway.onEvent({ type: 'approval.request', session_id: 'runtime-a', payload: approval })
    expect(state.approvals).toHaveLength(1)
    state.draft = 'Another question'
    expect(chat.canSend()).toBe(false)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'approval.respond')).toBe(false)
    await chat.approve(state.approvals[0]!, 'always')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'approval.respond')).toBe(false)
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'approval.respond' ? Promise.resolve({ resolved: 1 }) : ordinary(method, params, timeout))
    await chat.approve(state.approvals[0]!, 'once')
    expect(gateway.request).toHaveBeenCalledWith('approval.respond', { session_id: 'runtime-a', profile: 'work', request_id: 'command-one', choice: 'once' }, 300_000)
    expect(state.approvals).toEqual([])
    chat.dispose()
  })

  it('withdraws duplicate queue cards on request cancellation and preserves unrelated approvals', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const first = { request_id: 'one', command: 'First', choices: ['once', 'deny'] }
    const second = { request_id: 'two', command: 'Second', choices: ['once', 'deny'] }
    state.approvals = [first, second]
    gateway.onRequest({ id: 'server-one', method: 'approval', params: { ...first, session_id: 'runtime-a' } })
    gateway.onRequest({ id: 'server-two', method: 'approval', params: { ...second, session_id: 'runtime-a' } })
    gateway.onEvent({ type: 'request.cancel', session_id: 'runtime-a', payload: { id: 'server-one', reason: 'resolved' } })
    expect(state.approvals.map(entry => entry.request_id)).toEqual(['two'])
    expect(state.requests.map(entry => entry.id)).toEqual(['server-two'])
    await chat.approve(first, 'once')
    await chat.answer({ id: 'server-one', method: 'approval', params: first }, { choice: 'once' })
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'approval.respond' || method === 'request.answer')).toBe(false)
    gateway.onEvent({ type: 'approval.cancelled', session_id: 'runtime-a', payload: { request_ids: ['one'] } })
    expect(state.approvals).toHaveLength(1)
    gateway.onEvent({ type: 'approval.cancelled', session_id: 'runtime-a', payload: { request_ids: ['two'] } })
    expect(state.approvals).toEqual([])
    expect(state.requests).toEqual([])
    chat.dispose()
  })

  it('keeps an approval card after a failed decision and removes it only after a successful answer', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const request = { id: 'command-request', method: 'approval', params: { session_id: 'runtime-a', request_id: 'command', command: 'Command text', choices: ['once', 'deny'] } }
    gateway.onRequest(request)
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let failed = true
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'request.answer' && failed ? Promise.reject(new RpcError(5030, 'Decision failed')) : ordinary(method, params, timeout))
    await chat.answer(request, { choice: 'deny' })
    expect(state.error).toBe('Decision failed')
    expect(state.requests).toHaveLength(1)
    expect(state.actionPending).toBe(false)
    failed = false
    await chat.answer(request, { choice: 'deny' })
    expect(gateway.request).toHaveBeenCalledWith('request.answer', { profile: 'work', id: 'command-request', result: { choice: 'deny' } }, 300_000)
    expect(state.error).toBe('')
    expect(state.requests).toEqual([])
    chat.dispose()
  })

  it('keeps concurrent live tool calls in the transcript and matches completions by ID', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    const emit = (type: string, payload: Record<string, unknown>, seq: number, session_id = 'runtime-a') => gateway.onEvent?.({ type, payload, seq, session_id })
    emit('message.start', {}, 1)
    emit('tool.start', { tool_id: 'one', name: 'terminal', context: 'npm test', args: { command: 'npm test' } }, 2)
    emit('tool.start', { tool_id: 'two', name: 'read_file', context: 'README.md', args: { path: 'README.md' } }, 3)
    expect(state.running).toBe(true)
    expect(state.activity).toBe('')
    expect(state.messages.filter(message => message.role === 'tool').map(message => message.tool?.status)).toEqual(['running', 'running'])
    emit('tool.complete', { tool_id: 'two', name: 'read_file', result: { content: 'File contents' }, summary: 'Read file', duration_s: 1.2 }, 4)
    expect(state.messages.find(message => message.tool?.id === 'one')?.tool?.status).toBe('running')
    const second = state.messages.find(message => message.tool?.id === 'two')!
    expect(second.tool).toMatchObject({ status: 'completed', args: '{\n  "path": "README.md"\n}', context: 'README.md', summary: 'Read file', duration: 1.2 })
    expect(JSON.parse(second.text)).toEqual({ content: 'File contents' })
    emit('tool.complete', { tool_id: 'one', name: 'terminal', result: 'Tests passed' }, 5)
    emit('tool.complete', { tool_id: 'one', result: 'Duplicate' }, 5)
    emit('tool.start', { tool_id: 'one', name: 'terminal' }, 6)
    emit('tool.start', { tool_id: 'other', name: 'terminal' }, 7, 'runtime-b')
    expect(state.messages.filter(message => message.role === 'tool')).toHaveLength(2)
    expect(state.messages.find(message => message.tool?.id === 'one')).toMatchObject({ text: 'Tests passed', tool: { status: 'completed' } })
    emit('message.delta', { text: 'The result.' }, 8)
    expect(state.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'The result.' })
    chat.dispose()
  })

  it('accepts a tool completion without its start and replaces live rows with durable history', async () => {
    const { state, api, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onEvent?.({ type: 'tool.complete', session_id: 'runtime-a', payload: { tool_id: 'one', name: 'terminal', result: 'Tests passed' } })
    expect(state.messages.at(-1)).toMatchObject({ role: 'tool', text: 'Tests passed', tool: { status: 'completed' } })
    vi.mocked(api.history).mockResolvedValue({ ...history('a'), messages: [{ id: 1, role: 'user', content: 'question-a' }, { id: 2, role: 'tool', tool_name: 'terminal', content: 'Tests passed' }, { id: 3, role: 'assistant', content: 'Done' }] })
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-a', payload: { status: 'completed' } })
    await vi.waitFor(() => expect(state.connection).toBe('ready'))
    const tools = state.messages.filter(message => message.role === 'tool')
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ rowId: 2, role: 'tool', name: 'terminal', text: 'Tests passed' })
    chat.dispose()
  })

  it('loads session model choices and applies reasoning only to the current runtime', async () => {
    const { state, gateway, chat } = setup('a')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let effort = 'medium'
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'model.options') return { model: 'first', provider: 'configured', providers: [{ slug: 'configured', name: 'Configured', models: ['first', 'second'], authenticated: true }] }
      if (method === 'config.get') return { value: effort }
      if (method === 'config.set') { effort = String(params?.value); return { value: effort } }
      return ordinary(method, params, timeout)
    })
    await chat.start('work')
    await chat.refreshSettings()
    expect(state.model).toBe('first')
    expect(state.reasoning).toBe('medium')
    await chat.chooseReasoning('high')
    expect(gateway.request).toHaveBeenCalledWith('config.set', { key: 'reasoning', value: 'high', scope: 'session', session_id: 'runtime-a', profile: 'work' })
    expect(state.reasoning).toBe('high')
    state.running = true
    await chat.chooseReasoning('ultra')
    expect(effort).toBe('high')
    chat.dispose()
  })

  it('uses the accepted model info and refuses picks outside the configured inventory', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    await chat.refreshSettings()
    const applied = vi.fn(); chat.onModelApplied = applied
    const providers = [{ slug: 'configured', name: 'Configured', models: ['first', 'second'] }]
    state.modelProviders = providers
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let selected = 'first'
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'model.options') return { providers, model: selected, provider: 'configured' }
      if (method === 'config.get') return { value: 'high' }
      if (method === 'config.set') {
        selected = 'second'
        return { info: { model: 'second', provider: 'configured', reasoning_effort: 'high', reasoning_effort_wire: 'medium' }, warning: 'Hermes warning' }
      }
      return ordinary(method, params, timeout)
    })
    await chat.chooseModel({ model: 'unknown', provider: 'configured' })
    expect(vi.mocked(gateway.request).mock.calls.filter(call => call[0] === 'config.set')).toHaveLength(0)
    await chat.chooseModel({ model: 'second', provider: 'configured' })
    expect(gateway.request).toHaveBeenCalledWith('config.set', {
      key: 'model', value: 'second --provider configured --session', session_id: 'runtime-a',
      profile: 'work', scope: 'session', confirm_expensive_model: false,
    }, 300_000)
    expect(state.model).toBe('second')
    expect(state.provider).toBe('configured')
    expect(state.reasoning).toBe('high')
    expect(state.reasoningWire).toBe('medium')
    expect(state.settingsNotice).toBe('Hermes warning')
    expect(applied).toHaveBeenCalledExactlyOnceWith({ model: 'second', provider: 'configured' })
    chat.dispose()
  })

  it('allows an explicit provider switch after a terminal quota failure without replaying the prompt', async () => {
    const { state, gateway, chat } = setup('a')
    const providers = [
      { slug: 'openai-codex', name: 'Codex', models: ['codex-model'] },
      { slug: 'configured', name: 'Configured', models: ['other-model'] },
    ]
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'model.options') return { providers, model: 'codex-model', provider: 'openai-codex' }
      if (method === 'config.set') return { value: 'other-model', scope: 'session' }
      return ordinary(method, params, timeout)
    })
    await chat.start('work')
    await chat.refreshSettings()
    state.draft = 'Original ask'
    await chat.send()
    expect(state.running).toBe(true)
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-a', payload: { status: 'error', text: '', error: 'Codex subscription usage limit reached', recoverable: true } })
    await vi.waitFor(() => expect(state.error).toBe('Codex subscription usage limit reached'))
    expect(state.running).toBe(false)
    await chat.chooseModel({ model: 'other-model', provider: 'configured' })
    await chat.refreshSettings()
    expect(state).toMatchObject({ model: 'other-model', provider: 'configured', settingsError: '', settingsPending: false })
    expect(gateway.request).toHaveBeenCalledWith('config.set', { key: 'model', value: 'other-model --provider configured --session', session_id: 'runtime-a', profile: 'work', scope: 'session', confirm_expensive_model: false }, 300_000)
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
    state.draft = 'Explicit next ask'
    expect(chat.canSend()).toBe(true)
    chat.dispose()
  })

  it('requires explicit confirmation and does not claim a deferred model is already active', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    await chat.refreshSettings()
    state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['first', 'second'] }]
    state.model = 'first'
    state.provider = 'configured'
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'config.set') return params?.confirm_expensive_model
        ? { deferred: true, warning: 'Next turn uses the new model.' }
        : { confirm_required: true, confirm_message: 'This model costs more. Continue?' }
      return ordinary(method, params, timeout)
    })
    const choice = { model: 'second', provider: 'configured' }
    const applied = vi.fn(); chat.onModelApplied = applied
    await chat.chooseModel(choice)
    expect(state.model).toBe('first')
    expect(state.modelConfirmation?.message).toContain('costs more')
    expect(vi.mocked(gateway.request).mock.calls.filter(call => call[0] === 'config.set')).toHaveLength(1)
    state.draft = 'Question'
    expect(chat.canSend()).toBe(false)
    await chat.chooseModel(choice, true)
    expect(state.modelConfirmation).toBeUndefined()
    expect(state.model).toBe('first')
    expect(state.settingsNotice).toContain('queued for the next turn')
    expect(applied).not.toHaveBeenCalled()
    expect(gateway.request).toHaveBeenLastCalledWith('config.get', expect.anything())
    expect(vi.mocked(gateway.request).mock.calls.filter(call => call[0] === 'config.set').at(-1)?.[1]).toMatchObject({ value: 'second --provider configured --session', session_id: 'runtime-a', scope: 'session', confirm_expensive_model: true })
    chat.dispose()
  })

  it('creates a session before changing settings and preserves the unsent draft', async () => {
    const { state, gateway, chat } = setup()
    await chat.start('work')
    await chat.refreshSettings()
    state.draft = 'Keep this unsent message'
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => method === 'config.set' ? { value: params?.value } : ordinary(method, params, timeout))
    await chat.chooseReasoning('low')
    expect(state.draft).toBe('Keep this unsent message')
    expect(gateway.request).toHaveBeenCalledWith('session.create', expect.objectContaining({ source: 'desktop', profile: 'work' }))
    expect(gateway.request).toHaveBeenCalledWith('config.set', { key: 'reasoning', value: 'low', scope: 'session', session_id: 'runtime-new', profile: 'work' })
    chat.dispose()
  })

  it('ignores stale inventories and setting replies after switching conversations', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    await chat.refreshSettings()
    const oldInventory = deferred<unknown>()
    const oldSetting = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => {
      if (method === 'model.options' && params?.session_id === 'runtime-a') return oldInventory.promise
      if (method === 'config.set') return oldSetting.promise
      if (method === 'model.options') return Promise.resolve({ providers: [], model: 'model-b', provider: 'provider-b' })
      return ordinary(method, params, timeout)
    })
    const read = chat.refreshSettings()
    const change = chat.chooseReasoning('high')
    await Promise.resolve()
    await chat.open('b', 'work')
    oldInventory.resolve({ providers: [], model: 'wrong-a', provider: 'provider-a' })
    oldSetting.resolve({ value: 'ultra' })
    await Promise.all([read, change])
    await chat.refreshSettings()
    expect(state.model).toBe('model-b')
    expect(state.reasoning).toBe('medium')
    expect(state.settingsPending).toBe(false)
    chat.dispose()
  })

  it('preserves newer session info and never retries an ambiguous setting mutation', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    await chat.refreshSettings()
    const delayed = deferred<unknown>()
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'config.set' ? delayed.promise : ordinary(method, params, timeout))
    const change = chat.chooseReasoning('ultra')
    await Promise.resolve()
    gateway.onEvent?.({ type: 'session.info', session_id: 'runtime-a', payload: { reasoning_effort: 'ultra', reasoning_effort_wire: 'max' } })
    delayed.resolve({ value: 'high' })
    await change
    expect(state.reasoning).toBe('ultra')
    expect(state.reasoningWire).toBe('max')
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'config.set' ? Promise.reject(new ConnectionLost()) : ordinary(method, params, timeout))
    const before = vi.mocked(gateway.request).mock.calls.filter(call => call[0] === 'config.set').length
    await chat.chooseReasoning('low')
    expect(state.settingsError).toContain('may have reached Hermes')
    expect(vi.mocked(gateway.request).mock.calls.filter(call => call[0] === 'config.set')).toHaveLength(before + 1)
    chat.dispose()
  })

  it('debounces search, combines title and server matches, and preserves the current chat', async () => {
    vi.useFakeTimers()
    const { state, api, chat } = setup('a')
    await chat.start('work')
    state.sessions = [{ id: 'a', title: 'Local title', profile: 'work' }]
    const search = vi.spyOn(api, 'searchSessions').mockResolvedValue({ results: [
      { id: 'a', title: 'Local title', profile: 'work' }, { id: 'old', title: 'Older chat', profile: 'work' },
    ] })
    chat.searchConversations('loc')
    chat.searchConversations('local')
    expect(state.searchLoading).toBe(true)
    expect(chat.visibleSessions().map(session => session.id)).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(250)
    expect(search).toHaveBeenCalledExactlyOnceWith('local', 'work')
    expect(chat.visibleSessions().map(session => session.id)).toEqual(['a', 'old'])
    expect(state.selected).toBe('a')
    expect(state.runtime).toBe('runtime-a')
    chat.searchConversations('')
    expect(chat.visibleSessions()).toBe(state.sessions)
    expect(state.searchResults).toEqual([])
    expect(state.searchLoading).toBe(false)
    chat.dispose()
  })

  it('discards obsolete search responses after a newer query, clearing, or disposal', async () => {
    vi.useFakeTimers()
    const { state, api, chat } = setup()
    const first = deferred<{ results: [] }>()
    const second = deferred<{ results: [] }>()
    vi.spyOn(api, 'searchSessions').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    chat.searchConversations('first')
    await vi.advanceTimersByTimeAsync(250)
    chat.searchConversations('second')
    await vi.advanceTimersByTimeAsync(250)
    first.resolve({ results: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.searchLoading).toBe(true)
    chat.searchConversations('')
    second.resolve({ results: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.searchQuery).toBe('')
    expect(state.searchResults).toEqual([])
    chat.searchConversations('third')
    chat.dispose()
    await vi.advanceTimersByTimeAsync(250)
    expect(api.searchSessions).toHaveBeenCalledTimes(2)
  })

  it('reports search failures and handles expired login without changing the regular list', async () => {
    vi.useFakeTimers()
    const { state, api, chat } = setup('a')
    await chat.start('work')
    const sessions = state.sessions
    vi.spyOn(api, 'searchSessions').mockRejectedValueOnce(new HttpError(503, 'Search unavailable')).mockRejectedValueOnce(new HttpError(401, 'Session expired'))
    chat.searchConversations('logs')
    await vi.advanceTimersByTimeAsync(250)
    expect(state.searchError).toBe('Search unavailable')
    expect(state.searchLoading).toBe(false)
    expect(state.sessions).toBe(sessions)
    chat.searchConversations('logs')
    await vi.advanceTimersByTimeAsync(250)
    expect(state.connection).toBe('expired')
    chat.dispose()
  })

  it('marks offscreen completed replies unread and clears them after successful recovery', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-b', seq: 1 })
    expect(state.unreadReplies).toEqual([])
    await chat.open('b', 'work')
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-a', seq: 2, payload: { status: 'completed' } })
    expect(chat.hasUnreadReply({ id: 'a', profile: 'work' })).toBe(true)
    expect(chat.hasUnreadReply({ id: 'a', profile: 'other' })).toBe(false)
    expect(state.selected).toBe('b')
    expect(state.messages[0]?.text).toBe('question-b')
    await chat.open('a', 'work')
    expect(chat.hasUnreadReply({ id: 'a', profile: 'work' })).toBe(false)
    await chat.open('b', 'work')
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-a', seq: 2 })
    expect(state.unreadReplies).toEqual([])
    gateway.onEvent?.({ type: 'message.complete', session_id: 'runtime-a', seq: 3, payload: { status: 'interrupted' } })
    expect(state.unreadReplies).toEqual([])
    gateway.onEvent?.({ type: 'background.complete', session_id: 'runtime-a', seq: 4, payload: { task_id: 'side', text: 'Done' } })
    expect(chat.hasUnreadReply({ id: 'a', profile: 'work' })).toBe(true)
    chat.dispose()
  })

  it('recovers multiple saved batch cards on cold refresh and navigation without fabricating children', async () => {
    vi.useFakeTimers()
    const { state, api, gateway, chat } = setup('a')
    const page: HistoryPage = { ...history('a'), messages: [
      { id: 1, role: 'user', content: 'First question' },
      { id: 2, role: 'user', content: 'Full mixed results', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-a', task_count: 2, completed_count: 1, failed_count: 1, display_text: 'Batch A finished with issues' } },
      { id: 3, role: 'assistant', content: 'Interspersed reply' },
      { id: 4, role: 'system', content: 'Full successful results', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-b', task_count: 1, completed_count: 1, failed_count: 0, display_text: 'Batch B completed' } },
      { id: 5, role: 'assistant', content: 'Latest unrelated reply' },
    ] }
    vi.mocked(api.history).mockImplementation(async (id, profile) => id === 'a' && profile === 'work' ? page : { ...history(id), profile })
    await chat.start('work')
    const order = () => conversationTimeline(state.messages, state.tasks, state.running).map(item => item.key)
    expect(order()).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
    expect(state.tasks).toEqual([])
    expect(state.tasksBySession.get(JSON.stringify(['work', 'a']))).toEqual([])
    await chat.open('b', 'work')
    expect(state.messages.some(message => message.kind === 'async_delegation_complete')).toBe(false)
    await chat.open('a', 'work')
    expect(order()).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
    await chat.open('a', 'personal')
    expect(state.tasks).toEqual([])
    expect(state.messages.some(message => message.kind === 'async_delegation_complete')).toBe(false)
    await chat.open('a', 'work')
    expect(order()).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
    gateway.onDisconnect(1006)
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.connection).toBe('ready')
    expect(state.tasks).toEqual([])
    expect(order()).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
    chat.dispose()
  })

  it('does not treat the first roster after navigation or reconnect as a live completion of a stale cached child', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let status = 'running'
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' ? Promise.resolve({ subagents: params?.session_id === 'runtime-a' ? [{ subagent_id: 'child', status }] : [] }) : ordinary(method, params, timeout))
    await chat.start('work')
    await vi.advanceTimersByTimeAsync(0)
    await chat.open('b', 'work')
    status = 'completed'
    await chat.open('a', 'work')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.tasks[0]).toMatchObject({ status: 'completed', completedAfter: null })
    state.tasks = [{ key: 'child', goal: 'Stale cached child', status: 'running' }]
    gateway.onDisconnect(1006)
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.connection).toBe('ready')
    expect(state.tasks[0]).toMatchObject({ status: 'completed', completedAfter: null })
    chat.dispose()
  })

  it('anchors an authoritative durable failure observed after a known child disappears', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    let roster: import('../src/hermes/tasks').SubagentRoster = { subagents: [{ subagent_id: 'child', delegation_id: 'batch', status: 'running' }] }
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' ? Promise.resolve(roster) : ordinary(method, params, timeout))
    await chat.start('work')
    await vi.advanceTimersByTimeAsync(0)
    gateway.onEvent({ type: 'subagent.progress', session_id: 'runtime-a', seq: 1, payload: { subagent_id: 'child', delegation_id: 'batch', task_index: 0 } })
    roster = { subagents: [] }
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.tasks[0]).toMatchObject({ status: 'unknown', completedAfter: null })
    state.messages.push({ key: 'observed', role: 'assistant', text: 'Reply when failure was observed' })
    roster = { subagents: [], delegations: [{ delegation_id: 'batch', task_index: 0, status: 'failed', error: 'Authoritative error' }] }
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.tasks[0]).toMatchObject({ status: 'failed', completedAfter: { key: 'observed' } })
    chat.dispose()
  })

  it('preserves siblings through early warnings and retains their evidence at the later final batch', async () => {
    const { state, api, gateway, chat } = setup('a')
    const observed = { key: 'observed', role: 'assistant', text: 'Observed sibling success' }
    const warning = { id: 2, role: 'user', content: '[ASYNC DELEGATION TASK FAILED — batch, task 1/4]\nOne child failed while siblings continue.', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch', task_count: 1, completed_count: 0, failed_count: 1, display_text: 'Failed: Failed child' } }
    const final = { id: 4, role: 'user', content: '[ASYNC DELEGATION BATCH COMPLETE — batch]\nConsolidated results\n\n--- ✗ TASK 1/4: Failed child  (status=failed) ---\nError\n\n--- ✓ TASK 2/4: Success child  (status=completed) ---\nUnique successful sibling result\n\n--- ✗ TASK 3/4: Missing child  (status=unknown) ---\n(no summary — status=unknown)\n\n--- ✓ TASK 4/4: Working child  (status=completed) ---\nDone', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch', task_count: 4, completed_count: 2, failed_count: 1, display_text: 'Batch finished with issues' } }
    await chat.start('work')
    state.tasks = [
      { key: 'failed', delegationKey: 'batch:0', goal: 'Failed child', status: 'failed', summary: 'Error', completedAfter: observed },
      { key: 'success', delegationKey: 'batch:1', goal: 'Success child', status: 'completed', summary: 'Unique successful sibling result', completedAfter: observed },
      { key: 'missing', delegationKey: 'batch:2', goal: 'Missing child', status: 'unknown' },
      { key: 'working', delegationId: 'batch', delegationKey: 'batch:3', goal: 'Working child', status: 'running' },
    ]
    await chat.open('b', 'work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [{ id: 1, role: 'assistant', content: observed.text }, warning, { id: 3, role: 'assistant', content: 'Later unrelated reply' }] })
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' ? Promise.resolve({ subagents: [{ subagent_id: 'working', delegation_id: 'batch', status: 'running', goal: 'Working child' }] }) : ordinary(method, params, timeout))
    await chat.open('a', 'work')
    await vi.waitFor(() => expect(state.tasks.find(task => task.key === 'missing')?.status).toBe('unknown'))
    const cards = () => conversationTimeline(state.messages, state.tasks, false).flatMap(item => item.kind === 'tasks' ? item.tasks : [])
    expect(cards().map(task => task.key)).toEqual(['missing', 'failed', 'success'])
    expect(cards().find(task => task.key === 'success')?.summary).toBe('Unique successful sibling result')
    expect(state.tasks.find(task => task.key === 'success')?.completedAfter?.key).toBe('observed')
    expect(state.tasks.find(task => task.key === 'missing')?.completedAfter).toBeNull()
    expect(state.tasks.find(task => task.key === 'working')?.status).toBe('running')
    await chat.open('b', 'work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [warning, final, { id: 5, role: 'assistant', content: 'Latest unrelated reply' }] })
    await chat.open('a', 'work')
    expect(cards().map(task => task.key)).toEqual(['failed', 'success', 'missing'])
    expect(cards().find(task => task.key === 'success')?.summary).toBe('Unique successful sibling result')
    expect(state.tasks.filter(task => task.status !== 'running').map(task => task.completedAfter?.key)).toEqual(['row-4', 'row-4', 'row-4'])
    expect(state.tasks.find(task => task.key === 'missing')?.status).toBe('unknown')
    expect(state.tasks.find(task => task.key === 'working')?.status).toBe('running')
    chat.dispose()
    const cold = setup('a')
    vi.mocked(cold.api.history).mockResolvedValue({ ...history('a'), messages: [warning, final] })
    await cold.chat.start('work')
    expect(cold.state.tasks).toEqual([])
    expect(conversationTimeline(cold.state.messages, cold.state.tasks, false).map(item => item.key)).toEqual(['row-2', 'row-4'])
    cold.chat.dispose()
  })

  it('keeps cold terminal roster cards unanchored until pagination discovers their notices during streaming', async () => {
    const { state, api, gateway, chat } = setup('a')
    const latest: HistoryPage = { ...history('a'), pagination: { returned: 50, offset: 0, limit: 50 }, messages: [
      ...Array.from({ length: 48 }, (_, index) => ({ id: index + 5, role: index % 2 ? 'assistant' : 'user', content: `Recent message ${index}` })),
      { id: 53, role: 'user', content: 'Unrelated latest question' },
      { id: 54, role: 'assistant', content: 'Latest reply' },
    ] }
    vi.mocked(api.history).mockImplementation(async (id, _profile, offset) => offset ? { ...history(id), pagination: { returned: 4, offset: 50, limit: 50 }, messages: [
      { id: 1, role: 'user', content: 'Old question' },
      { id: 2, role: 'system', content: '[ASYNC DELEGATION COMPLETE — batch-a]\n--- RESULT ---\nSaved A results', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-a', completed_count: 1 } },
      { id: 3, role: 'assistant', content: 'Reply between batches' },
      { id: 4, role: 'user', content: '[ASYNC DELEGATION COMPLETE — batch-b]\n--- RESULT ---\nSaved B results', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-b', completed_count: 1 } },
    ] } : latest)
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' ? Promise.resolve({ subagents: [
      { subagent_id: 'child-a', delegation_id: 'batch-a', status: 'completed' },
      { subagent_id: 'child-b', delegation_id: 'batch-b', status: 'failed' },
    ] }) : ordinary(method, params, timeout))
    await chat.start('work')
    await vi.waitFor(() => expect(state.tasks).toHaveLength(2))
    expect(state.tasks.map(task => task.completedAfter)).toEqual([null, null])
    expect(conversationTimeline(state.messages, state.tasks, false)[0]?.kind).toBe('tasks')
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1 })
    gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', seq: 2, payload: { text: 'Streaming ' } })
    const assistant = state.messages.at(-1)!
    await chat.older()
    gateway.onEvent({ type: 'message.delta', session_id: 'runtime-a', seq: 3, payload: { text: 'continued' } })
    expect(state.messages.at(-1)).toBe(assistant)
    expect(assistant.text).toBe('Streaming continued')
    expect(state.tasks.map(task => task.completedAfter?.key)).toEqual(['row-2', 'row-4'])
    expect(conversationTimeline(state.messages, state.tasks, true).map(item => item.key)).toEqual(['row-1', 'row-2', 'row-3', 'row-4', ...latest.messages.map(row => `row-${row.id}`)])
    expect(state.tasksBySession.get(JSON.stringify(['work', 'a']))?.map(task => task.completedAfter?.key)).toEqual(['row-2', 'row-4'])
    chat.dispose()
  })

  it('repairs already misplaced terminal cache cards before an unavailable roster can settle', async () => {
    const { state, api, gateway, chat } = setup('a')
    await chat.start('work')
    state.tasks = ['a', 'b'].map(id => ({ key: `child-${id}`, delegationId: `batch-${id}`, goal: `Task ${id}`, status: 'completed', completedAfter: { key: 'row-5', role: 'assistant', text: 'Latest unrelated reply' } }))
    await chat.open('b', 'work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [
      { id: 1, role: 'user', content: 'Question' },
      { id: 2, role: 'system', content: '[ASYNC DELEGATION COMPLETE — batch-a]\n--- RESULT ---\nSaved A', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-a' } },
      { id: 3, role: 'assistant', content: 'Interspersed reply' },
      { id: 4, role: 'system', content: '[ASYNC DELEGATION COMPLETE — batch-b]\n--- RESULT ---\nSaved B', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch-b' } },
      { id: 5, role: 'assistant', content: 'Latest unrelated reply' },
    ] })
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' ? Promise.reject(new RpcError(-32601, 'Unavailable')) : ordinary(method, params, timeout))
    await chat.open('a', 'work')
    expect(state.tasks.map(task => task.completedAfter?.key)).toEqual(['row-2', 'row-4'])
    expect(conversationTimeline(state.messages, state.tasks, false).filter(item => item.kind === 'tasks')).toEqual([])
    chat.dispose()
  })

  it('anchors a cached orphan during history recovery even when the roster is unavailable', async () => {
    const { state, api, gateway, chat } = setup('a')
    await chat.start('work')
    state.tasks = [{ key: 'child', delegationKey: 'batch:0', goal: 'Check logs', status: 'unknown' }]
    await chat.open('b', 'work')
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), messages: [
      { id: 1, role: 'user', content: 'question-a' },
      { id: 2, role: 'system', content: '[ASYNC DELEGATION COMPLETE — batch]\nRestart failure', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'batch', task_count: 1, failed_count: 1 } },
      { id: 3, role: 'user', content: 'Later question' },
    ] })
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list'
      ? Promise.reject(new RpcError(-32601, 'Method not found')) : ordinary(method, params, timeout))
    await chat.open('a', 'work')
    expect(state.tasks[0]).toMatchObject({ status: 'unknown', completedAfter: { key: 'row-2' } })
    state.messages.push({ key: 'new', role: 'user', text: 'Another question' })
    expect(state.tasks[0]?.completedAfter?.key).toBe('row-2')
    await vi.waitFor(() => expect(state.taskError).toBe('Background task status unavailable.'))
    chat.dispose()
  })

  it('recovers background tasks independently of the main turn and scopes them to each conversation', async () => {
    const { state, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => method === 'subagent.list'
      ? { subagents: params?.session_id === 'runtime-a' ? [{ subagent_id: 'child', goal: 'Check logs', status: 'running' }] : [] }
      : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    await vi.waitFor(() => expect(state.tasks[0]?.key).toBe('child'))
    expect(state.running).toBe(false)
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBe('working')
    gateway.onEvent?.({ type: 'subagent.complete', session_id: 'runtime-b', payload: { subagent_id: 'child', status: 'failed' } })
    expect(state.tasks[0]?.status).toBe('running')
    gateway.onEvent?.({ type: 'subagent.complete', session_id: 'runtime-a', payload: { subagent_id: 'child', status: 'completed', summary: 'Logs checked' } })
    expect(state.tasks[0]).toMatchObject({ status: 'completed', summary: 'Logs checked' })
    await chat.open('b', 'work')
    expect(state.tasks).toEqual([])
    await chat.open('a', 'work')
    expect(state.tasks[0]?.summary).toBe('Logs checked')
    chat.dispose()
  })

  it('keeps the sidebar working for offscreen tasks when the main runtime is idle', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => method === 'subagent.list'
      ? { subagents: params?.session_id === 'runtime-a' ? [{ subagent_id: 'child', goal: 'Check logs', status: 'running' }] : [] }
      : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    await vi.advanceTimersByTimeAsync(0)
    await chat.open('b', 'work')
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.running).toBe(false)
    expect(state.tasks).toEqual([])
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBe('working')
    expect(chat.sessionStatus({ id: 'a', profile: 'other' })).toBeUndefined()
    gateway.onEvent({ type: 'subagent.complete', session_id: 'runtime-a', seq: 1, payload: { subagent_id: 'child', status: 'completed' } })
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBeUndefined()
    expect(state.tasks).toEqual([])
    gateway.onEvent({ type: 'subagent.start', session_id: 'runtime-a', seq: 2, payload: { subagent_id: 'second', goal: 'More checks' } })
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBe('working')
    gateway.onEvent({ type: 'subagent.complete', session_id: 'runtime-a', seq: 3, payload: { subagent_id: 'second', status: 'failed' } })
    gateway.onEvent({ type: 'subagent.start', session_id: 'runtime-a', seq: 2, payload: { subagent_id: 'second' } })
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBeUndefined()
    chat.dispose()
  })

  it('does not let a delayed roster overwrite a completion event or a different conversation', async () => {
    const { state, gateway, chat } = setup('a')
    const delayed = deferred<unknown>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' && params?.session_id === 'runtime-a'
      ? delayed.promise : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    gateway.onEvent?.({ type: 'subagent.complete', session_id: 'runtime-a', payload: { subagent_id: 'child', goal: 'Check logs', status: 'completed' } })
    delayed.resolve({ subagents: [{ subagent_id: 'child', status: 'running' }] })
    await Promise.resolve()
    expect(state.tasks[0]?.status).toBe('completed')
    await chat.open('b', 'work')
    expect(state.tasks).toEqual([])
    chat.dispose()
  })

  it('polls idle-session tasks, rejects replies after switching, and stops polling on disposal', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    const delayed = deferred<unknown>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    let calls = 0
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list' && ++calls === 2
      ? delayed.promise : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(2)
    await chat.open('b', 'work')
    delayed.resolve({ subagents: [{ subagent_id: 'a-child', goal: 'Wrong conversation', status: 'running' }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.tasks).toEqual([])
    chat.dispose()
    const disposedCalls = calls
    await vi.advanceTimersByTimeAsync(10000)
    expect(calls).toBe(disposedCalls)
  })

  it('keeps chat usable when the task roster is unsupported', async () => {
    const { state, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'subagent.list'
      ? Promise.reject(new RpcError(-32601, 'Method not found')) : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    expect(state.connection).toBe('ready')
    await vi.waitFor(() => expect(state.taskError).toBe('Background task status unavailable.'))
    gateway.onEvent?.({ type: 'subagent.start', session_id: 'runtime-a', payload: { subagent_id: 'child', goal: 'Check logs' } })
    expect(state.tasks[0]?.goal).toBe('Check logs')
    chat.dispose()
  })

  it('does not delay chat startup for an optional running-status request', async () => {
    const { state, gateway, chat } = setup('a')
    const delayed = deferred<unknown>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.active_list'
      ? delayed.promise : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    expect(state.connection).toBe('ready')
    expect(state.runtime).toBe('runtime-a')
    delayed.resolve({ sessions: [] })
    chat.dispose()
  })

  it('uses stored IDs and profile-scoped runtime status for background conversations', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    let active = [
      { id: 'runtime-b', session_key: 'b', status: 'working' },
      { id: 'runtime-c', session_key: 'c', status: 'starting' },
    ]
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => method === 'session.active_list'
      ? { sessions: active } : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    expect(gateway.request).toHaveBeenCalledWith('session.active_list', { profile: 'work' })
    expect(chat.sessionStatus({ id: 'b', profile: 'work' })).toBe('working')
    expect(chat.sessionStatus({ id: 'b', profile: 'other' })).toBeUndefined()
    expect(chat.sessionStatus({ id: 'c', profile: 'work' })).toBeUndefined()
    active = [{ id: 'runtime-b', session_key: 'b', status: 'waiting' }]
    await vi.advanceTimersByTimeAsync(5000)
    expect(chat.sessionStatus({ id: 'b', profile: 'work' })).toBe('waiting')
    active = []
    await vi.advanceTimersByTimeAsync(5000)
    expect(chat.sessionStatus({ id: 'b', profile: 'work' })).toBeUndefined()
    chat.dispose()
    const calls = vi.mocked(gateway.request).mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(gateway.request).toHaveBeenCalledTimes(calls)
    expect(state.running).toBe(false)
  })

  it('keeps a newly running conversation marked when switching away despite a delayed status response', async () => {
    vi.useFakeTimers()
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onEvent({ type: 'message.start', session_id: 'runtime-a', seq: 1, payload: {} })
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBe('working')
    const delayed = deferred<unknown>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.active_list'
      ? delayed.promise : ordinaryRequest(method, params, timeout))
    await vi.advanceTimersByTimeAsync(5000)
    await chat.open('b', 'work')
    delayed.resolve({ sessions: [] })
    await Promise.resolve()
    expect(state.selected).toBe('b')
    expect(chat.sessionStatus({ id: 'a', profile: 'work' })).toBe('working')
    expect(chat.sessionStatus({ id: 'b', profile: 'work' })).toBeUndefined()
    chat.dispose()
  })

  it('shows request failures while retrying instead of leaving an unexplained empty UI', async () => {
    vi.useFakeTimers()
    const { state, api, chat } = setup()
    vi.mocked(api.request).mockRejectedValue(new TypeError('Failed to fetch'))
    await chat.start()
    expect(state.connection).toBe('reconnecting')
    expect(state.error).toBe('Failed to fetch')
    vi.mocked(api.request).mockResolvedValue({ auth_required: false })
    await chat.connect()
    expect(state.connection).toBe('ready')
    expect(state.error).toBe('')
    expect(state.activity).toBe('')
    chat.dispose()
  })

  it.each(['local', 'hosted'])('uses the %s bridge for remote authentication and ticket renewal', async mode => {
    const { state, api, gateway, chat } = setup()
    vi.mocked(api.request).mockImplementation(async path => {
      if (path === '/api/agora/connection') return { mode, endpoint: 'https://remote-hermes.test' }
      if (path === '/api/status') return { auth_required: true }
      if (path === '/api/auth/me') return { display_name: 'Operator' }
      throw new Error(`Unexpected browser request: ${path}`)
    })
    await chat.start('work')
    expect(state.connection).toBe('ready')
    expect(state.bridgeMode).toBe(true)
    expect(state.endpoint).toBe('https://remote-hermes.test')
    expect(gateway.connect).toHaveBeenCalledWith('wss://hermes.test/api/ws', undefined)
    await chat.connect()
    expect(gateway.connect).toHaveBeenCalledTimes(2)
    expect(api.request).not.toHaveBeenCalledWith('/api/auth/ws-ticket', expect.anything())
    chat.dispose()
  })

  it('uses REST stored IDs and profile for resume, runtime IDs for actions', async () => {
    const { state, api, gateway, chat } = setup('a')
    await chat.start('work')
    expect(state.connection).toBe('ready')
    expect(state.selected).toBe('a')
    expect(state.runtime).toBe('runtime-a')
    expect(api.history).toHaveBeenCalledWith('a', 'work')
    expect(gateway.request).toHaveBeenCalledWith('session.resume', expect.objectContaining({ source: 'desktop', session_id: 'a', profile: 'work', omit_messages: true, close_on_disconnect: false }))
    state.draft = 'new synthetic prompt'
    await chat.send()
    expect(gateway.request).toHaveBeenCalledWith('prompt.submit', { session_id: 'runtime-a', profile: 'work', text: 'new synthetic prompt' })
    expect(state.draft).toBe('')
    chat.dispose()
  })


  it('resumes an exact unpersisted draft after a history 404 without creating a replacement', async () => {
    const { state, api, gateway, chat } = setup('draft')
    vi.mocked(api.history).mockRejectedValue(new HttpError(404, 'Session not found'))
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => method === 'session.resume'
      ? { ...snapshot('draft'), message_count: 0, info: { lazy: true } } : ordinaryRequest(method, params, timeout))
    await chat.start('work')
    expect(state.connection).toBe('ready')
    expect(state.selected).toBe('draft')
    expect(state.runtime).toBe('runtime-draft')
    expect(state.messages).toHaveLength(0)
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'session.create')).toBe(false)
    chat.dispose()
  })

  it('does not let a late history response replace a newly selected session', async () => {
    const { state, api, chat } = setup()
    await chat.start('work')
    const slow = deferred<HistoryPage>()
    vi.mocked(api.history).mockImplementation(id => id === 'a' ? slow.promise : Promise.resolve(history(id)))
    const old = chat.open('a', 'work')
    await chat.open('b', 'work')
    slow.resolve(history('a'))
    await old
    expect(state.selected).toBe('b')
    expect(state.messages[0].text).toBe('question-b')
    expect(state.connection).toBe('ready')
    chat.dispose()
  })


  it('does not apply a stale resume snapshot or its pending requests', async () => {
    const { state, gateway, chat } = setup()
    await chat.start('work')
    const slow = deferred<Snapshot>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.resume' && params?.session_id === 'a'
      ? slow.promise : ordinaryRequest(method, params, timeout))
    const opening = chat.open('a', 'work')
    await vi.waitFor(() => expect(gateway.request).toHaveBeenCalledWith('session.resume', expect.objectContaining({ session_id: 'a' })))
    await chat.open('b', 'work')
    slow.resolve({ ...snapshot('a'), running: true, open_requests: [{ id: 'old', method: 'clarify', params: { session_id: 'runtime-a' } }] })
    await opening
    expect(state.selected).toBe('b')
    expect(state.running).toBe(false)
    expect(state.requests).toHaveLength(0)
    chat.dispose()
  })

  it('interrupts the selected runtime and retains upstream failure details', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    state.running = true
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.interrupt'
      ? Promise.reject(new RpcError(4091, 'Interrupt refused')) : ordinaryRequest(method, params, timeout))
    await chat.stop()
    expect(gateway.request).toHaveBeenCalledWith('session.interrupt', { session_id: 'runtime-a', profile: 'work' }, 300_000)
    expect(state.error).toBe('Interrupt refused')
    expect(state.running).toBe(true)
    chat.dispose()
  })

  it('renews the ticket and resumes after reconnect without resending an ambiguous prompt', async () => {
    vi.useFakeTimers()
    const { state, api, gateway, chat } = setup('a')
    let tickets = 0
    vi.mocked(api.request).mockImplementation(async path => {
      if (path === '/api/agora/connection') return {}
      if (path === '/api/status') return { auth_required: true }
      if (path === '/api/auth/me') return { display_name: 'Operator' }
      return { ticket: `ticket-${++tickets}` }
    })
    await chat.start('work')
    const submit = deferred<unknown>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'prompt.submit' ? submit.promise : ordinaryRequest(method, params, timeout))
    state.draft = 'synthetic draft'
    const sending = chat.send()
    gateway.onDisconnect(1006)
    submit.reject(new ConnectionLost())
    await sending
    expect(state.connection).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.connection).toBe('ready')
    expect(state.draft).toBe('synthetic draft')
    expect(state.uncertain).toBe(true)
    expect(chat.canSend()).toBe(false)
    expect(gateway.connect).toHaveBeenNthCalledWith(1, 'wss://hermes.test/api/ws', 'ticket-1')
    expect(gateway.connect).toHaveBeenNthCalledWith(2, 'wss://hermes.test/api/ws', 'ticket-2')
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
    chat.acknowledgeUncertain()
    expect(chat.canSend()).toBe(true)
    chat.dispose()
  })

  it('rejects stale sudo answers after withdrawal or ownership replacement', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    const old = state.requests[0]
    gateway.onEvent({ type: 'request.cancel', session_id: 'runtime-a', payload: { id: 'sudo-1' } })
    await chat.answer(old, { value: 'fictional-stale-password' })
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    const replaced = state.requests[0]
    await chat.open('b', 'other')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-b' } })
    await chat.answer(replaced, { value: 'fictional-stale-password' })
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'request.answer')).toEqual([])
    expect(state.requests).toHaveLength(1)
    chat.dispose()
  })

  it('never displays a sudo response error that might echo the password', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    vi.mocked(gateway.request).mockRejectedValueOnce(new RpcError(500, 'Rejected fictional-error-password'))
    await chat.answer(state.requests[0], { value: 'fictional-error-password' })
    expect(state.error).toBe('Unable to confirm the sudo response. Check the pending request before trying again; it will not be retried automatically.')
    expect(state.requests).toHaveLength(1)
    expect(state.actionPending).toBe(false)
    expect(JSON.stringify(state.messages)).not.toContain('fictional-error-password')
    chat.dispose()
  })

  it('does not settle a replacement sudo card when an old answer completes', async () => {
    const { state, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    const pending = deferred<{ status: string }>()
    vi.mocked(gateway.request).mockReturnValueOnce(pending.promise)
    const answering = chat.answer(state.requests[0], { value: 'fictional-delayed-password' })
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    pending.resolve({ status: 'ok' })
    await answering
    expect(state.requests).toHaveLength(1)
    chat.dispose()
  })

  it('scopes sudo replay and cancellation to the current runtime and profile', async () => {
    const { state, api, gateway, chat } = setup('a')
    await chat.start('work')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-b' } })
    expect(state.requests).toEqual([])
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    const original = state.requests[0]
    gateway.onEvent({ type: 'request.cancel', session_id: 'runtime-b', payload: { id: 'sudo-1' } })
    expect(state.requests).toEqual([original])
    vi.mocked(api.history).mockResolvedValueOnce({ ...history('a'), profile: 'other' })
    await chat.open('a', 'other')
    gateway.onRequest({ id: 'sudo-1', method: 'sudo', params: { session_id: 'runtime-a' } })
    await chat.answer(original, { value: 'fictional-old-profile' })
    expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'request.answer')).toEqual([])
    await chat.answer(state.requests[0], { value: '' })
    expect(gateway.request).toHaveBeenCalledWith('request.answer', { id: 'sudo-1', profile: 'other', result: { value: '' } }, 300_000)
    expect(state.requests).toEqual([])
    chat.dispose()
  })

  it.each(['vault.code', 'sudo'])('restores %s and sends its exact value only through request.answer', async requestMethod => {
    const { state, gateway, chat } = setup('a')
    const ordinary = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'session.resume') return {
        ...snapshot('a'), running: true,
        open_requests: [{ id: 'secure-1', method: requestMethod, params: { session_id: 'runtime-a', site: 'Example', command: 'sudo echo [REDACTED]' } }],
      }
      return ordinary(method, params, timeout)
    })
    await chat.start('work')
    expect(state.requests[0].method).toBe(requestMethod)
    const messages = JSON.stringify(state.messages)
    await chat.answer(state.requests[0], { value: '  fictional-input  ' })
    expect(gateway.request).toHaveBeenCalledWith('request.answer', { profile: 'work', id: 'secure-1', result: { value: '  fictional-input  ' } }, 300_000)
    expect(state.requests).toHaveLength(0)
    expect(JSON.stringify(state.messages)).toBe(messages)
    expect(state.draft).toBe('')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
    chat.dispose()
  })

  it('restores running state, pending approvals, and clarification IDs', async () => {
    const { state, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'session.resume') return {
        ...snapshot('a'), running: true,
        inflight: { user: 'question-a', assistant: 'partial answer' },
        open_requests: [{ id: 'clarify-1', method: 'clarify', params: { session_id: 'runtime-a', questions: [{ qid: 'q1', question: 'Which?' }] } }],
      }
      if (method === 'approval.pending') return { approvals: [{ request_id: 'approval-1', choices: ['once', 'deny'] }] }
      return ordinaryRequest(method, params, timeout)
    })
    await chat.start('work')
    expect(state.running).toBe(true)
    expect(state.messages.map(message => message.text)).toEqual(['question-a', 'partial answer'])
    expect(state.approvals[0].request_id).toBe('approval-1')
    expect(state.requests[0].id).toBe('clarify-1')
    await chat.answer(state.requests[0], { answers: { q1: 'one' } })
    expect(gateway.request).toHaveBeenCalledWith('request.answer', { profile: 'work', id: 'clarify-1', result: { answers: { q1: 'one' } } }, 300_000)
    expect(state.requests).toHaveLength(0)
    chat.dispose()
  })

  it('keeps post-snapshot events and suppresses duplicate sequence numbers', async () => {
    const { state, gateway, chat } = setup('a')
    const pending = deferred<{ approvals: [] }>()
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'approval.pending' ? pending.promise : ordinaryRequest(method, params, timeout))
    const starting = chat.start('work')
    await vi.waitFor(() => expect(gateway.request).toHaveBeenCalledWith('approval.pending', expect.anything()))
    const event = { type: 'message.delta', session_id: 'runtime-a', seq: 9, payload: { text: 'live tail' } }
    gateway.onEvent(event)
    pending.resolve({ approvals: [] })
    await starting
    expect(state.messages.at(-1)?.text).toBe('live tail')
    gateway.onEvent(event)
    expect(state.messages.at(-1)?.text).toBe('live tail')
    gateway.onEvent({ ...event, session_id: 'runtime-b', seq: 10 })
    expect(state.messages.at(-1)?.text).toBe('live tail')
    chat.dispose()
  })

  it('rereads history when a turn completes during the recovery window', async () => {
    const { state, api, gateway, chat } = setup('a')
    let resumes = 0
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation(async (method, params, timeout) => {
      if (method === 'session.resume' && resumes++ === 0) {
        gateway.onEvent({ type: 'message.complete', session_id: 'runtime-a', payload: { text: 'completed' } })
        vi.mocked(api.history).mockResolvedValue({ ...history('a'), messages: [
          { id: 1, role: 'user', content: 'question-a' }, { id: 2, role: 'assistant', content: 'completed' },
        ] })
      }
      return ordinaryRequest(method, params, timeout)
    })
    await chat.start('work')
    expect(api.history).toHaveBeenCalledTimes(2)
    const resumeCalls = vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'session.resume')
    expect(resumeCalls).toHaveLength(2)
    expect(resumeCalls.every(([, params]) => params?.source === 'desktop')).toBe(true)
    expect(state.messages.at(-1)?.text).toBe('completed')
    expect(state.running).toBe(false)
    chat.dispose()
  })

  it('pauses on auth expiry, but reports a forbidden response separately', async () => {
    const expired = setup('a')
    vi.mocked(expired.api.request).mockRejectedValue(new HttpError(401, 'Unauthorized'))
    await expired.chat.start()
    expect(expired.state.connection).toBe('expired')
    expect(expired.gateway.connect).not.toHaveBeenCalled()
    expired.chat.dispose()
    const forbidden = setup('a')
    vi.mocked(forbidden.api.request).mockRejectedValue(new HttpError(403, 'Forbidden'))
    await forbidden.chat.start()
    expect(forbidden.state.connection).toBe('failed')
    expect(forbidden.state.error).toBe('Forbidden')
    forbidden.chat.dispose()
  })

  it('shows resume and deletion failures instead of replacing the conversation', async () => {
    const { state, api, gateway, chat } = setup('a')
    const ordinaryRequest = vi.mocked(gateway.request).getMockImplementation()!
    vi.mocked(gateway.request).mockImplementation((method, params, timeout) => method === 'session.resume'
      ? Promise.reject(new RpcError(4007, 'Session not found')) : ordinaryRequest(method, params, timeout))
    await chat.start()
    expect(state.selected).toBe('a')
    expect(state.error).toBe('Session not found')
    expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'session.create')).toBe(false)
    vi.spyOn(api, 'delete').mockRejectedValue(new HttpError(409, 'Session is writing'))
    await chat.deleteSelected()
    expect(state.selected).toBe('a')
    expect(state.error).toBe('Session is writing')
    chat.dispose()
  })

  it('carries a compression descendant into the URL and retains drafts per session', async () => {
    const { state, api, chat, navigations } = setup('a')
    vi.mocked(api.history).mockImplementation(async id => history(id === 'a' ? 'descendant' : id))
    await chat.start('work')
    expect(state.selected).toBe('descendant')
    expect(navigations.at(-1)).toBe('descendant')
    state.draft = 'unsent draft'
    await chat.open('b', 'work')
    state.draft = 'another draft'
    await chat.open('descendant', 'work')
    expect(state.draft).toBe('unsent draft')
    await chat.open('a', 'work')
    expect(state.selected).toBe('descendant')
    expect(state.draft).toBe('unsent draft')
    chat.dispose()
  })
})
