import { afterEach, expect, it, vi } from 'vitest'
import { AgentChannel, agentChannelState, agentReplyCount } from '../src/hermes/agent-channel'
import { ChatClient, initialState } from '../src/hermes/chat'
import { HermesApi } from '../src/hermes/api'
import { Gateway } from '../src/hermes/gateway'
import { deferred } from './helpers/deferred'

const scope = JSON.stringify(['https://hermes.test', 'alice', 'work'])
const summary = (extra = {}) => ({ id: 'existing', order: 1, created: 1, ask: 'Original first ask', rootKey: 'row-1', title: 'Cached title', updated: 100, replyCount: 7, latestReplyId: 10, readThrough: 0, unread: true, unreadKey: 'row-10', cachedAt: 100, ...extra })
const snapshot = (entries: unknown[] = [summary()], extra = {}) => ({ scope, principal: 'alice', profile: 'work', entries, hasMore: false, summaryCache: true, summaryPending: false, ...extra })
it('searches original asks and older accepted threads only, without hydrating the feed or prepared chats', async () => {
  const { channel, state, api, clients } = fixture()
  await channel.enable()
  state.entries = [summary({ ask: 'Needle in original ask', title: 'Unrelated generated title' })]
  state.memberIds.add('prepared')
  vi.spyOn(api, 'searchSessions').mockResolvedValue({ results: [
    { id: 'project', profile: 'work', title: 'Needle project' },
    { id: 'older', profile: 'work', title: 'Older thread' },
    { id: 'prepared', profile: 'work' },
    { id: 'foreign', profile: 'other' },
    { id: 'child', profile: 'work', source: 'subagent' },
  ] })
  vi.mocked(api.request).mockClear().mockImplementation(async path => {
    const ids = new URL(path, 'https://agora.test').searchParams.getAll('id')
    expect(ids).toEqual(['project', 'older', 'prepared'])
    return snapshot([{ id: 'older', order: 1, created: 1 }], { preparedIds: ['prepared'] })
  })
  channel.searchConversations('needle')
  await vi.waitFor(() => expect(state.searchLoading).toBe(false))
  expect(api.searchSessions).toHaveBeenCalledWith('needle', 'work')
  expect(channel.searchResults().map(row => row.id)).toEqual(['existing', 'older'])
  expect(api.request).toHaveBeenCalledTimes(1)
  expect(state.entries.map(row => row.id)).toEqual(['existing'])
  expect(clients).toHaveLength(1)
})

it('bounds native search membership checks and reports the native result cap without hydrating threads', async () => {
  const { channel, state, api, clients } = fixture()
  await channel.enable()
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: `match-${index}`, profile: 'work' }))
  vi.spyOn(api, 'searchSessions').mockResolvedValue({ results: rows })
  vi.mocked(api.request).mockClear().mockImplementation(async path => {
    const ids = new URL(path, 'https://agora.test').searchParams.getAll('id')
    return snapshot(ids.map((id, index) => ({ id, order: index + 1, created: 1 })))
  })
  channel.searchConversations('match')
  await vi.waitFor(() => expect(state.searchLoading).toBe(false))
  expect(vi.mocked(api.request).mock.calls.map(([path]) => new URL(path, 'https://agora.test').searchParams.getAll('id').length)).toEqual([40, 40, 20])
  expect(channel.searchResults()).toHaveLength(100)
  expect(state.searchLimited).toBe(true)
  expect(state.entries).toEqual([])
  expect(clients).toHaveLength(1)
  channel.searchConversations('')
  expect(channel.searchResults()).toEqual([])
  expect(state.searchLimited).toBe(false)
})

it('discards older queries, membership failures and responses after scope replacement', async () => {
  const { channel, state, api } = fixture()
  await channel.enable()
  const delayed = deferred<{ results: { id: string }[] }>()
  vi.spyOn(api, 'searchSessions').mockReturnValueOnce(delayed.promise).mockResolvedValue({ results: [{ id: 'older' }] })
  channel.searchConversations('first')
  await vi.waitFor(() => expect(api.searchSessions).toHaveBeenCalledTimes(1))
  vi.mocked(api.request).mockRejectedValue(new Error('Unavailable'))
  channel.searchConversations('second')
  await vi.waitFor(() => expect(state.searchLoading).toBe(false))
  expect(state.searchError).toMatch(/Agent/)
  expect(channel.searchResults()).toEqual([])
  delayed.resolve({ results: [{ id: 'stale' }] })
  await Promise.resolve()
  expect(channel.searchResults()).toEqual([])
  const membership = deferred<unknown>()
  vi.mocked(api.request).mockReturnValue(membership.promise)
  channel.searchConversations('third')
  await vi.waitFor(() => expect(api.searchSessions).toHaveBeenCalledTimes(3))
  channel.scope('https://hermes.test', 'bob', 'work')
  membership.resolve(snapshot([{ id: 'older', order: 1, created: 1 }]))
  await Promise.resolve()
  expect(state.searchQuery).toBe('')
  expect(channel.searchResults()).toEqual([])
})

it('acknowledges Agent references read in a project only through the observed scoped conversation', () => {
  const { channel, state } = fixture()
  state.entries = [summary()]
  state.enabled = true
  const reader = new ChatClient(initialState())
  Object.assign(reader.state, { selected: 'existing', connection: 'ready', endpoint: 'https://hermes.test', principal: 'alice', launchProfile: 'work', profile: 'work', messages: [{ key: 'row-9', rowId: 9, role: 'assistant', text: 'Older reply' }] })
  channel.readConversation(reader)
  expect(state.entries[0]!.unread).toBe(true)
  reader.state.messages.push({ key: 'row-10', rowId: 10, role: 'assistant', text: 'Latest reply' })
  reader.state.principal = 'bob'
  channel.readConversation(reader)
  expect(state.entries[0]!.unread).toBe(true)
  reader.state.principal = 'alice'
  channel.readConversation(reader)
  expect(state.entries[0]!.unread).toBe(false)
  reader.dispose()
})
it('excludes the live prepared root and recovery without guessing ordinary untitled chat ownership', async () => {
  const { channel, state } = fixture()
  await channel.enable()
  state.root!.state.selected = 'prepared'
  expect(channel.isMember({ id: 'prepared', profile: 'work' })).toBe(true)
  expect(channel.isMember({ id: 'prepared', profile: 'other' })).toBe(false)
  expect(channel.isMember({ id: 'ordinary', profile: 'work' })).toBe(false)
  const old = state.root!
  state.recovery = old; state.root = undefined
  expect(channel.isMember({ id: 'prepared', profile: 'work' })).toBe(true)
  old.state.principal = 'bob'
  expect(channel.isMember({ id: 'prepared', profile: 'work' })).toBe(false)
  expect(state.entries).toEqual([])
})

it('recovers prepared membership on a second client through bounded lookups without adding feed entries', async () => {
  const { channel, state, api } = fixture()
  await channel.enable()
  const rows = Array.from({ length: 83 }, (_, index) => ({ id: `row-${index}`, profile: 'work', title: '', source: 'desktop' }))
  vi.mocked(api.request).mockClear().mockImplementation(async path => {
    const ids = new URL(path, 'https://agora.test').searchParams.getAll('id')
    return snapshot([], { preparedIds: ids.filter(id => Number(id.slice(4)) % 2 === 0) })
  })
  await channel.syncMembership(rows)
  expect(api.request).toHaveBeenCalledTimes(3)
  expect(rows.filter(row => channel.isMember(row))).toHaveLength(42)
  expect(channel.isMember(rows[1]!)).toBe(false)
  expect(state.entries).toEqual([])
  channel.scope('https://hermes.test', 'bob', 'work')
  expect(state.memberIds.size).toBe(0)
})

it('registers model-prepared roots durably before any prompt and prepares replacement roots without phantom asks', async () => {
  const { channel, state, api } = fixture(client => {
    vi.mocked(client.chooseModel).mockImplementation(async choice => {
      client.onModelRequested(choice)
      await client.newChat()
      client.state.model = choice.model; client.state.provider = choice.provider
      await client.onModelApplied(choice)
    })
    vi.mocked(client.newChat).mockImplementation(async () => {
      client.state.selected = `prepared-${serial++}`; client.state.runtime = `runtime-${serial}`
      await client.onSessionPrepared()
    })
  })
  let serial = 1
  const prepared = new Set<string>()
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'prepare') { prepared.add(body.id); return { scope, principal: 'alice', profile: 'work', id: body.id, prepared: true } }
    if (body?.action === 'model') return { scope, principal: 'alice', profile: 'work', modelPreference: { model: body.model, provider: body.provider } }
    if (body?.id) return { scope, principal: 'alice', profile: 'work', entry: { id: body.id, order: 1, created: 1 } }
    return snapshot([], { preparedSessions: true, modelPreference: { model: 'second', provider: 'configured' } })
  })
  await channel.enable()
  expect([...prepared]).toEqual(['prepared-1'])
  expect(state.entries).toEqual([])
  expect(state.root!.send).not.toHaveBeenCalled()
  state.root!.state.draft = 'First real ask'
  await channel.launch()
  expect([...prepared]).toEqual(['prepared-1', 'prepared-2'])
  expect(state.entries.map(entry => entry.id)).toEqual(['prepared-1'])
  expect(channel.isMember({ id: 'prepared-2', profile: 'work' })).toBe(true)
})

it.each(['accepted', 'unknown', 'rejected'] as const)('retains explicit prepared ownership after %s prompt settlement without inventing a feed entry or resending', async outcome => {
  const { channel, state, api } = fixture()
  let stored = false
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'prepare') return { scope, principal: 'alice', profile: 'work', id: body.id, prepared: stored }
    if (body?.id) throw new Error('Mapping unavailable')
    return snapshot([], { preparedSessions: true })
  })
  await channel.enable()
  const root = state.root!
  vi.mocked(root.send).mockImplementation(async () => { stored = true; root.state.submission = outcome; root.state.uncertain = outcome === 'unknown' })
  root.state.draft = 'Ask once'
  await channel.launch()
  expect(state.recoveryKind).toBe(outcome === 'accepted' ? 'mapping' : outcome === 'unknown' ? 'unknown' : 'unsent')
  expect(state.entries).toEqual([])
  expect(state.memberIds.has(root.state.selected)).toBe(true)
  expect(channel.isMember({ id: root.state.selected, profile: 'work' })).toBe(true)
  await channel.launch(); await channel.recoverMapping()
  expect(root.send).toHaveBeenCalledOnce()
})

it('retries failed prepared registration from membership refresh without sending a prompt', async () => {
  const { channel, state, api } = fixture()
  let failing = true
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'prepare') {
      if (failing) throw new Error('Storage unavailable')
      return { scope, principal: 'alice', profile: 'work', id: body.id, prepared: true }
    }
    return snapshot([], { preparedSessions: true })
  })
  await channel.enable()
  const root = state.root!
  root.state.selected = 'prepared'; root.state.runtime = 'runtime-prepared'
  await root.onSessionPrepared()
  expect(state.membershipError).toMatch(/not saved/i)
  expect(channel.isMember({ id: 'prepared', profile: 'work' })).toBe(true)
  failing = false
  await channel.syncMembership([{ id: 'prepared', profile: 'work' }])
  expect(state.memberIds.has('prepared')).toBe(true)
  expect(state.membershipError).toBe('')
  expect(root.send).not.toHaveBeenCalled()
  expect(state.entries).toEqual([])
})

it('retains failed prepared provenance across unsent root replacement and retries only metadata', async () => {
  const { channel, state, api } = fixture()
  let failing = true
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'prepare') {
      if (failing) throw new Error('Storage unavailable')
      return { scope, principal: 'alice', profile: 'work', id: body.id, prepared: true }
    }
    return snapshot([], { preparedSessions: true })
  })
  await channel.enable()
  const old = state.root!
  old.state.draft = 'Retain this draft'
  await channel.launch()
  const id = old.state.selected
  expect(state.recoveryKind).toBe('unsent')
  expect(old.send).not.toHaveBeenCalled()
  await channel.resumeDraft()
  expect(state.root).not.toBe(old)
  expect(channel.isMember({ id, profile: 'work' })).toBe(true)
  failing = false
  await channel.syncMembership([{ id, profile: 'work' }])
  expect(state.memberIds.has(id)).toBe(true)
  expect(old.send).not.toHaveBeenCalled()
  expect(state.root!.send).not.toHaveBeenCalled()
})

it('does not send after prepared verification outlives the root client owner', async () => {
  const { channel, state, api } = fixture()
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST' ? pending.promise : snapshot([], { preparedSessions: true }))
  await channel.enable()
  const root = state.root!
  root.state.draft = 'Do not cross owners'
  const launch = channel.launch()
  await vi.waitFor(() => expect(vi.mocked(api.request).mock.calls.some(([, options]) => options?.body && JSON.parse(String(options.body)).action === 'prepare')).toBe(true))
  root.state.principal = 'bob'
  pending.resolve({ scope, principal: 'alice', profile: 'work', id: root.state.selected, prepared: true })
  await launch
  expect(root.send).not.toHaveBeenCalled()
})

it('consumes persisted warm metadata without transcript reads and uses exact cached counts for partial threads', async () => {
  const { channel, state, api } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.refresh()
  await channel.preview('existing')
  expect(state).toHaveProperty('summaryCache', true)
  expect(state.entries[0]).toMatchObject(summary())
  expect(state.entries[0]).toMatchObject({ ask: 'Original first ask', rootKey: 'row-1' })
  expect(api.request).toHaveBeenCalledTimes(1)
  const thread = initialState(); thread.connection = 'ready'; thread.selected = 'existing'; thread.hasOlder = true
  expect(agentReplyCount(state.entries[0]!, thread)).toBe(7)
  thread.hasOlder = false; thread.messages = [{ key: 'row-1', role: 'user', text: 'Root' }, { key: 'row-2', role: 'assistant', text: 'Answer' }]
  expect(agentReplyCount(state.entries[0]!, thread)).toBe(1)
  vi.mocked(api.request).mockResolvedValue(snapshot([summary({ replyCount: null })]))
  await channel.refresh()
  expect(agentReplyCount(state.entries[0]!)).toBeUndefined()
})
const channels: AgentChannel[] = []
it('persists actual durable read watermarks and fences stale snapshots and acknowledgements from newer unread replies', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing')
  const owner = clients.at(-1)!; owner.state.selected = 'existing'
  owner.state.messages = [{ key: 'row-15', rowId: 15, role: 'assistant', text: 'Seen ahead of cache' }]
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST' ? pending.promise : snapshot())
  channel.setReading('existing'); channel.setReading('existing')
  await vi.waitFor(() => expect(api.request).toHaveBeenCalledWith(expect.any(String), { method: 'POST', body: JSON.stringify({ scope, action: 'read', id: 'existing', readThrough: 15 }) }))
  channel.close()
  await channel.refresh()
  expect(state.entries[0]).toMatchObject({ readThrough: 15, unread: false })
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST' ? pending.promise : snapshot([summary({ cachedAt: 200, latestReplyId: 20, unreadKey: 'row-20' })]))
  await channel.refresh()
  pending.resolve({ ...snapshot(), entry: summary({ readThrough: 15, unread: false, unreadKey: undefined }) })
  await vi.waitFor(() => expect(state.entries[0]!.readThrough).toBe(15))
  await Promise.resolve(); await Promise.resolve()
  expect(state.entries[0]).toMatchObject({ latestReplyId: 20, unread: true, unreadKey: 'row-20' })
  expect(vi.mocked(api.request).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
})
it('batches cache-mode completion refreshes and follows pending summaries with bounded coalesced polling', async () => {
  vi.useFakeTimers()
  try {
    const { channel, state, api } = fixture()
    const rows = [summary(), summary({ id: 'second', order: 2 })]
    vi.mocked(api.request).mockResolvedValue(snapshot(rows))
    await channel.refresh()
    vi.mocked(api.request).mockClear().mockImplementation(async () => snapshot(rows, { summaryPending: true }))
    await Promise.all([channel.preview('existing', true), channel.preview('second', true), channel.preview('existing', true)])
    const posts = vi.mocked(api.request).mock.calls.filter(([, options]) => options?.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(JSON.parse(String(posts[0]![1]!.body))).toEqual({ scope, action: 'refresh', ids: ['existing', 'second'] })
    expect(api.request).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.request).mock.calls.every(([path]) => !path.includes('/messages'))).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.request).toHaveBeenCalledTimes(22)
    expect(vi.getTimerCount()).toBe(0)
    expect(state.entries[0]!.title).toBe('Cached title')
  } finally { vi.useRealTimers() }
})
it('acknowledges newly cached replies while the owning thread remains visibly read', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing')
  clients.at(-1)!.state.selected = 'existing'
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body))
      return { ...snapshot(), entry: summary({ latestReplyId: body.readThrough, readThrough: body.readThrough, unread: false, cachedAt: body.readThrough }) }
    }
    return snapshot([summary({ cachedAt: 200, latestReplyId: 20, unreadKey: 'row-20' })])
  })
  channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toBe(''))
  await channel.refresh()
  await vi.waitFor(() => expect(state.entries[0]!.readThrough).toBe(20))
  expect(state.entries[0]!.unread).toBe(false)
  await vi.waitFor(() => expect(api.request).toHaveBeenCalledWith(expect.any(String), { method: 'POST', body: JSON.stringify({ scope, action: 'read', id: 'existing', readThrough: 20 }) }))
})
it('keeps a new completion unread through a stale cache refresh and an old read receipt', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing')
  const owner = clients.at(-1)!; owner.state.selected = 'existing'
  const receipt = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    return body?.action === 'read' ? receipt.promise : snapshot([summary({ unread: false, readThrough: 10, unreadKey: undefined })])
  })
  channel.setReading('existing')
  await Promise.resolve(); channel.close()
  owner.onReply({ id: 'existing', profile: 'work' })
  await channel.preview('existing', true)
  receipt.resolve({ ...snapshot(), entry: summary({ readThrough: 10, unread: false, unreadKey: undefined }) })
  await Promise.resolve(); await Promise.resolve()
  expect(state.entries[0]!.unread).toBe(true)
  vi.mocked(api.request).mockResolvedValue(snapshot([summary({ latestReplyId: 20, cachedAt: 200, unreadKey: 'row-20' })]))
  await channel.refresh()
  expect(state.entries[0]).toMatchObject({ unread: true, unreadKey: 'row-20' })
})
it('consumes summaries from deep-link lookups and accepted mapping responses', async () => {
  const { channel, state, api } = fixture()
  await channel.enable()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.open('existing')
  expect(state.entries[0]!.title).toBe('Cached title')
  expect(state.summaryCache).toBe(true)
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST' ? { ...snapshot(), entry: summary({ id: 'stored-2', order: 2 }) } : snapshot())
  state.root!.state.draft = 'Fresh ask stays local'
  await channel.launch()
  expect(state.entries.find(entry => entry.id === 'stored-2')).toMatchObject({ title: 'Cached title', ask: 'Fresh ask stays local', replyCount: 7 })
})
it('accepts pending cache entries without an acquired title or timestamp and persists their watermark', async () => {
  const { channel, state, api, clients } = fixture()
  const { title: _title, updated: _updated, ...pending } = summary({ replyCount: null, cachedAt: 0 })
  vi.mocked(api.request).mockResolvedValue(snapshot([pending]))
  await channel.enable()
  expect(state.summaryCache).toBe(true)
  expect(state.entries[0]).toMatchObject({ cachedAt: 0, latestReplyId: 10, unread: true })
  await channel.open('existing'); clients.at(-1)!.state.selected = 'existing'
  vi.mocked(api.request).mockResolvedValue({ ...snapshot(), entry: { ...pending, readThrough: 10, unread: false } })
  channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toBe(''))
})
it('keeps failed read persistence retryable without losing cached metadata or leaking rejections', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing'); clients.at(-1)!.state.selected = 'existing'
  vi.mocked(api.request).mockClear().mockRejectedValue(new Error('Offline'))
  channel.setReading('existing'); channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toMatch(/not saved/i))
  expect(api.request).toHaveBeenCalledTimes(1)
  expect(state.entries[0]).toMatchObject({ title: 'Cached title', readThrough: 10, unread: false })
  vi.mocked(api.request).mockResolvedValue({ ...snapshot(), entry: summary({ readThrough: 10, unread: false, unreadKey: undefined }) })
  channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toBe(''))
  expect(api.request).toHaveBeenCalledTimes(2)
})
it('settles a read receipt before the server has acquired its first summary without repeated writes', async () => {
  const { channel, state, api, clients } = fixture()
  const entry = { id: 'existing', order: 1, created: 1, latestReplyId: 0, readThrough: 0, unread: false }
  vi.mocked(api.request).mockResolvedValue(snapshot([entry]))
  await channel.enable(); await channel.open('existing')
  const owner = clients.at(-1)!
  owner.state.selected = 'existing'
  owner.state.messages = [{ key: 'row-2', rowId: 2, role: 'assistant', text: 'Seen before cache hydration' }]
  vi.mocked(api.request).mockClear().mockResolvedValue({ ...snapshot(), entry: { ...entry, readThrough: 2 } })
  try {
    channel.setReading('existing')
    for (let turn = 0; turn < 16; turn++) await Promise.resolve()
    expect(api.request).toHaveBeenCalledTimes(1)
    expect(state.entries[0]!.readThrough).toBe(2)
  } finally { channel.dispose() }
})
it.each(['dispatch', 'settlement'])('fences persisted read %s across a scope replacement', async phase => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing'); clients.at(-1)!.state.selected = 'existing'
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockClear().mockReturnValue(pending.promise)
  channel.setReading('existing')
  if (phase === 'settlement') await Promise.resolve()
  channel.scope('https://hermes.test', 'bob', 'work')
  pending.resolve({ ...snapshot(), entry: summary({ readThrough: 10, unread: false }) })
  await Promise.resolve(); await Promise.resolve()
  expect(state.entries).toEqual([])
  expect(state.summaryCache).toBe(false)
  expect(api.request).toHaveBeenCalledTimes(phase === 'dispatch' ? 0 : 1)
})
it('loads persisted read and unread states after controller replacement without history replay', async () => {
  const first = fixture()
  vi.mocked(first.api.request).mockResolvedValue(snapshot())
  await first.channel.refresh()
  expect(first.state.entries[0]!.unread).toBe(true)
  first.channel.dispose()
  const next = fixture()
  vi.mocked(next.api.request).mockResolvedValue(snapshot([summary({ readThrough: 10, unread: false, unreadKey: undefined })]))
  await next.channel.refresh(); await next.channel.preview('existing')
  expect(next.state.entries[0]).toMatchObject({ readThrough: 10, unread: false, title: 'Cached title', ask: 'Original first ask', rootKey: 'row-1' })
  expect(next.api.request).toHaveBeenCalledTimes(1)
})
it.each([{ ask: 42 }, { ask: '' }, { ask: 'x'.repeat(16_385) }, { rootKey: 'row--2' }, { rootKey: 'row-9007199254740992' }, { title: 'x'.repeat(513) }, { replyCount: -1 }, { replyCount: '7' }, { updated: NaN }, { latestReplyId: -1 }, { readThrough: 1.5 }, { unread: 'true' }, { unreadKey: 'row--2' }, { cachedAt: -1 }])('rejects invalid summary fields %j without discarding the last good cache', async invalid => {
  const { channel, state, api } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.refresh()
  vi.mocked(api.request).mockResolvedValue(snapshot([summary(invalid)]))
  await channel.refresh()
  expect(state.entries[0]).toMatchObject(summary())
  expect(state.error).toMatch(/invalid/i)
})
it.each(['complete', 'failure', 'scope', 'dispose'])('stops pending-summary polling after %s', async reason => {
  vi.useFakeTimers()
  try {
    const { channel, state, api } = fixture()
    vi.mocked(api.request).mockResolvedValue(snapshot(undefined, { summaryPending: true }))
    await channel.refresh(); await channel.refresh()
    expect(vi.getTimerCount()).toBe(1)
    if (reason === 'complete') { vi.mocked(api.request).mockResolvedValue(snapshot()); await channel.refresh() }
    if (reason === 'failure') vi.mocked(api.request).mockRejectedValue(new Error('Offline'))
    if (reason === 'scope') channel.scope('https://hermes.test', 'bob', 'work')
    if (reason === 'dispose') channel.dispose()
    const calls = vi.mocked(api.request).mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.request).toHaveBeenCalledTimes(calls + (reason === 'failure' ? 1 : 0))
    expect(vi.getTimerCount()).toBe(0)
    if (reason === 'failure') expect(state.entries[0]!.title).toBe('Cached title')
  } finally { vi.useRealTimers() }
})
it('does not mistake cache catch-up to an already-read durable row for a newer completion', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing')
  const owner = clients.at(-1)!; owner.state.selected = 'existing'
  owner.state.messages = [{ key: 'row-15', rowId: 15, role: 'assistant', text: 'Already seen' }]
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    return body?.action === 'read' ? { ...snapshot(), entry: summary({ readThrough: 15, unread: false }) } : snapshot([summary({ latestReplyId: 15, readThrough: 15, unread: false, cachedAt: 200 })])
  })
  channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toBe(''))
  channel.close()
  owner.onReply({ id: 'existing', profile: 'work' })
  await channel.preview('existing', true)
  expect(state.entries[0]!.unread).toBe(true)
})
it('persists rows observed during a followed completion before its cache refresh settles after leaving', async () => {
  const { channel, state, api, clients } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot())
  await channel.enable(); await channel.open('existing')
  const owner = clients.at(-1)!; owner.state.selected = 'existing'
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    return body?.action === 'read' ? { ...snapshot(), entry: summary({ readThrough: body.readThrough, unread: false }) } : snapshot([summary({ latestReplyId: 20, cachedAt: 200, unreadKey: 'row-20' })])
  })
  channel.setReading('existing')
  await vi.waitFor(() => expect(state.entries[0]!.error).toBe(''))
  owner.state.messages = [{ key: 'row-20', rowId: 20, role: 'assistant', text: 'Seen live' }]
  owner.onReply({ id: 'existing', profile: 'work' })
  channel.close()
  await channel.preview('existing', true)
  expect(state.entries[0]).toMatchObject({ readThrough: 20, unread: false })
})
afterEach(() => { channels.splice(0).forEach(channel => channel.dispose()) })
function fixture(configure?: (client: ChatClient) => void) {
  const state = agentChannelState()
  const api = new HermesApi()
  const clients: ChatClient[] = []
  vi.spyOn(api, 'request').mockImplementation(async (_path, options) => options?.method === 'POST' ? { scope, principal: 'alice', profile: 'work', entry: { id: JSON.parse(String(options.body)).id, order: Number(JSON.parse(String(options.body)).id.split('-').at(-1)), created: 1 } } : { scope, principal: 'alice', profile: 'work', entries: [], hasMore: false })
  const make = () => {
    const child = initialState(); child.connection = 'ready'; child.profile = 'work'; child.launchProfile = 'work'; child.principal = 'alice'; child.endpoint = 'https://hermes.test'
    const client = { state: child, refreshSettings: vi.fn(async () => { child.settingsError = ''; child.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['first', 'second'] }] }), chooseModel: vi.fn(async (choice: { model: string; provider: string }) => { client.onModelRequested(choice); child.model = choice.model; child.provider = choice.provider; client.onModelApplied(choice) }), onModelRequested: () => {}, onModelApplied: () => {}, start: vi.fn(async () => {}), open: vi.fn(async () => {}), dispose: vi.fn(), newChat: vi.fn(async () => { child.selected = `stored-${clients.length}`; child.runtime = `runtime-${clients.length}` }), send: vi.fn(async () => { child.submission = 'accepted'; child.draft = ''; child.running = true }), onReply: () => {}, quarantineUncertain: vi.fn(() => { child.uncertain = true }), acknowledgeUncertain: vi.fn(() => { child.uncertain = false }) } as unknown as ChatClient
    configure?.(client)
    clients.push(client); return client
  }
  const channel = new AgentChannel(state, api, make)
  channels.push(channel)
  channel.scope('https://hermes.test', 'alice', 'work')
  return { state, api, clients, channel }
}
it('notifies the exact mapped ask before next-root setup, using normal thread navigation', async () => {
  const starting = deferred<void>()
  let serial = 0
  const { state, channel } = fixture(client => {
    if (++serial === 2) vi.mocked(client.start).mockImplementation(() => starting.promise)
  })
  await channel.enable()
  const root = state.root!
  root.state.draft = 'Open this ask before any answer'
  const open = vi.spyOn(channel, 'open')
  const mapped = vi.fn((id: string) => { void channel.open(id) })
  const launch = channel.launch(mapped)
  await vi.waitFor(() => expect(mapped).toHaveBeenCalledExactlyOnceWith(root.state.selected))
  expect(open).toHaveBeenCalledExactlyOnceWith(root.state.selected)
  expect(state.selected).toBe(root.state.selected)
  expect(state.threads.get(state.selected)).toBe(root)
  expect(root.state.running).toBe(true)
  expect(state.busy).toBe(true)
  channel.close()
  starting.resolve(); await launch
  expect(state.selected).toBe('')
  expect(mapped).toHaveBeenCalledOnce()
})
it.each(['open-close', 'close', 'scope', 'rejected', 'unknown', 'mapping-error'] as const)('does not auto-open after delayed submission is invalidated by %s or its recovery', async reason => {
  const sending = deferred<void>()
  const { state, channel, api } = fixture()
  await channel.enable()
  const root = state.root!
  root.state.draft = 'Submit once'
  vi.mocked(root.send).mockImplementation(async () => { await sending.promise; root.state.submission = reason === 'rejected' ? 'rejected' : reason === 'unknown' ? 'unknown' : 'accepted' })
  const mapped = vi.fn()
  const launch = channel.launch(mapped)
  await vi.waitFor(() => expect(root.send).toHaveBeenCalledOnce())
  if (reason === 'open-close') { state.entries.push({ id: 'other', order: 10, created: 1 }); await channel.open('other'); channel.close() }
  if (reason === 'close') channel.close()
  if (reason === 'scope') channel.scope('https://hermes.test', 'bob', 'work')
  if (reason === 'mapping-error') vi.mocked(api.request).mockRejectedValueOnce(new Error('Mapping unavailable'))
  sending.resolve(); await launch
  expect(mapped).not.toHaveBeenCalled()
  if (reason === 'mapping-error') {
    await channel.recoverMapping()
    expect(state.entries.some(entry => entry.id === root.state.selected)).toBe(true)
    expect(mapped).not.toHaveBeenCalled()
  }
  expect(root.send).toHaveBeenCalledOnce()
})
it('keeps a fresh root mounted through delayed controller and model restoration without sharing the accepted thread', async () => {
  const starting = deferred<void>(), settings = deferred<void>()
  let serial = 0
  const { state, channel, api, clients } = fixture(client => {
    if (++serial !== 2) return
    vi.mocked(client.start).mockImplementation(() => starting.promise)
    vi.mocked(client.refreshSettings).mockImplementation(async () => {
      await settings.promise
      client.state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['second'] }]
    })
  })
  const choice = { model: 'second', provider: 'configured' }
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'model') return { scope, principal: 'alice', profile: 'work', modelPreference: choice }
    if (body?.id) return { scope, principal: 'alice', profile: 'work', entry: { id: body.id, order: 1, created: 1 } }
    return snapshot([], { modelPreference: choice })
  })
  await channel.enable()
  const accepted = state.root!
  accepted.state.draft = 'One accepted ask'
  const launch = channel.launch()
  await vi.waitFor(() => expect(clients).toHaveLength(2))
  expect(state.root).toBe(clients[1])
  expect(state.root).not.toBe(accepted)
  expect(state.threads.get(accepted.state.selected)).toBe(accepted)
  expect(state.root!.state).toMatchObject({ draft: '', running: false, runtime: '', selected: '', uncertain: false })
  expect(state.modelReady).toBe(false)
  expect(state.busy).toBe(true)
  await channel.launch()
  expect(accepted.send).toHaveBeenCalledOnce()
  starting.resolve()
  await vi.waitFor(() => expect(state.modelRestoring).toBe(true))
  state.root!.state.draft = 'Separate next draft'
  accepted.state.draft = 'Thread-only draft'
  settings.resolve()
  await launch
  expect(state.root!.state.draft).toBe('Separate next draft')
  expect(state.root!.chooseModel).toHaveBeenCalledExactlyOnceWith(choice)
  expect(state.root!.send).not.toHaveBeenCalled()
  expect(state.modelReady).toBe(true)
  expect(state.busy).toBe(false)
})

it('retries only the next root after a mapped ask when its replacement connection fails', async () => {
  let serial = 0
  const { state, channel, clients, api } = fixture(client => {
    if (++serial === 2) vi.mocked(client.start).mockRejectedValue(new Error('Replacement unavailable'))
  })
  await channel.enable()
  const accepted = state.root!
  accepted.state.draft = 'Accepted exactly once'
  await channel.launch()
  expect(state.entries).toHaveLength(1)
  expect(state.recovery).toBeUndefined()
  expect(state.error).toBe('Replacement unavailable')
  expect(state.root).toBe(clients[1])
  expect(state.root!.state.connection).toBe('failed')
  expect(state.modelReady).toBe(false)
  state.root!.state.draft = 'Retain the next draft through retry'
  vi.mocked(api.request).mockClear()
  await channel.enable()
  expect(state.root).toBe(clients[2])
  expect(state.root!.state.draft).toBe('Retain the next draft through retry')
  expect(state.modelReady).toBe(true)
  expect(state.error).toBe('')
  expect(accepted.send).toHaveBeenCalledOnce()
  expect(state.threads.get(accepted.state.selected)).toBe(accepted)
  expect(api.request).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'POST' }))
  expect(clients[1]!.dispose).toHaveBeenCalled()
})

it('keeps automatic model restoration pending without announcing an unconfirmed model error', async () => {
  const switching = deferred<void>()
  const choice = { model: 'second', provider: 'configured' }
  const { state, channel, api, clients } = fixture(client => {
    vi.mocked(client.chooseModel).mockImplementation(async value => {
      client.onModelRequested(value)
      await switching.promise
      client.state.model = value.model; client.state.provider = value.provider
      await client.onModelApplied(value)
    })
  })
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST'
    ? { scope, principal: 'alice', profile: 'work', modelPreference: choice }
    : snapshot([], { modelPreference: choice }))
  const enabling = channel.enable()
  await vi.waitFor(() => expect(clients[0]?.chooseModel).toHaveBeenCalled())
  try {
    expect(state.modelError).toBe('')
    expect(state.modelRestoring).toBe(true)
    expect(state.modelReady).toBe(false)
  } finally { switching.resolve(); await enabling }
  expect(state.modelRestoring).toBe(false)
  expect(state.modelReady).toBe(true)
  expect(state.modelError).toBe('')
})

it('restores a saved model before launch and on the next root without changing opened threads', async () => {
  const { state, channel, api, clients } = fixture()
  const choice = { model: 'second', provider: 'configured' }
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : undefined
    if (body?.action === 'model') return { scope, principal: 'alice', profile: 'work', modelPreference: choice }
    if (body?.id) return { scope, principal: 'alice', profile: 'work', entry: { id: body.id, order: 1, created: 1 } }
    return snapshot([], { modelPreference: choice })
  })
  await channel.enable()
  expect(clients[0]!.chooseModel).toHaveBeenCalledExactlyOnceWith(choice)
  expect(state.modelReady).toBe(true)
  state.root!.state.draft = 'Ask'
  await channel.launch()
  expect(clients[1]!.chooseModel).toHaveBeenCalledExactlyOnceWith(choice)
  state.entries.push({ id: 'existing', order: 2, created: 1 })
  await channel.open('existing')
  expect(clients[2]!.chooseModel).not.toHaveBeenCalled()
})
it('blocks unavailable saved models but allows an explicit available choice without silently clearing the preference', async () => {
  const { state, channel, api } = fixture()
  const saved = { model: 'missing', provider: 'configured' }
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: saved }))
  await channel.enable()
  expect(state.modelReady).toBe(false)
  expect(state.modelError).toMatch(/unavailable/i)
  state.root!.state.draft = 'Do not silently send'
  await channel.launch()
  expect(state.root!.send).not.toHaveBeenCalled()
  await state.root!.chooseModel({ model: 'second', provider: 'configured' })
  expect(state.modelReady).toBe(true)
  await vi.waitFor(() => expect(state.modelError).toMatch(/not saved/i))
  expect(state.modelPreference).toEqual({ model: 'second', provider: 'configured' })
})
it('keeps an applied unsaved choice authoritative over stale metadata refreshes', async () => {
  const { state, channel, api } = fixture()
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') throw new Error('Storage unavailable')
    return snapshot([], { modelPreference: null })
  })
  await channel.enable()
  const choice = { model: 'second', provider: 'configured' }
  await state.root!.chooseModel(choice)
  await vi.waitFor(() => expect(state.modelError).toMatch(/not saved/))
  await channel.refresh()
  expect(state.modelPreference).toEqual(choice)
  expect(state.modelReady).toBe(true)
})
it('does not invalidate Agent model readiness for a pick refused while its runtime is busy', async () => {
  const state = agentChannelState(), api = new HermesApi(), gateway = new Gateway()
  const child = initialState()
  const providers = [
    { slug: 'openai-codex', name: 'Codex', models: ['codex-model'] },
    { slug: 'configured', name: 'Configured', models: ['other-model'] },
  ]
  Object.assign(child, { connection: 'ready', endpoint: 'https://hermes.test', principal: 'alice', profile: 'work', launchProfile: 'work', runtime: 'runtime', selected: 'prepared', model: 'codex-model', provider: 'openai-codex', modelProviders: providers })
  vi.spyOn(api, 'request').mockImplementation(async (_path, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    return body?.action === 'model'
      ? { scope, principal: 'alice', profile: 'work', modelPreference: { model: body.model, provider: body.provider } }
      : snapshot([], { modelPreference: null })
  })
  vi.spyOn(gateway, 'request').mockImplementation(async (method, params) => {
    if (method === 'config.set') return { value: params?.value, scope: 'session' }
    if (method === 'model.options') return { model: 'codex-model', provider: 'openai-codex', providers }
    if (method === 'config.get') return { value: 'medium' }
    throw new Error(`Unexpected RPC: ${method}`)
  })
  const client = new ChatClient(child, api, gateway, { origin: 'https://hermes.test', selected: () => '', select: () => {} })
  vi.spyOn(client, 'start').mockResolvedValue()
  const channel = new AgentChannel(state, api, () => client)
  channels.push(channel)
  channel.scope('https://hermes.test', 'alice', 'work')
  await channel.enable()
  gateway.onEvent?.({ type: 'session.info', session_id: 'runtime', payload: { running: true } })
  gateway.onEvent?.({ type: 'error', session_id: 'runtime', payload: { message: 'Provider limit reached while work is still settling' } })
  const choice = { model: 'other-model', provider: 'configured' }
  await client.chooseModel(choice)
  expect(child.running).toBe(true)
  expect(gateway.request).not.toHaveBeenCalledWith('config.set', expect.anything(), expect.anything())
  expect(state.modelReady).toBe(true)
  expect(state.modelError).toBe('')
  gateway.onEvent?.({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  await client.chooseModel(choice)
  await vi.waitFor(() => expect(state.modelError).toBe(''))
  expect(state.modelReady).toBe(true)
  expect(state.modelPreference).toEqual(choice)
  expect(child.model).toBe(choice.model)
  expect(gateway.request).toHaveBeenCalledWith('config.set', { key: 'model', value: 'other-model --provider configured --session', session_id: 'runtime', profile: 'work', scope: 'session', confirm_expensive_model: false }, 300_000)
  expect(vi.mocked(gateway.request).mock.calls.filter(([method]) => method === 'config.set')).toHaveLength(1)
  expect(vi.mocked(gateway.request).mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false)
})

it('does not silently unblock a failed explicit first model choice on retry', async () => {
  const { state, channel, api } = fixture()
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: null }))
  await channel.enable()
  const root = state.root!
  vi.mocked(root.chooseModel).mockImplementation(async choice => { root.onModelRequested(choice); root.state.settingsError = 'Switch rejected' })
  await root.chooseModel({ model: 'second', provider: 'configured' })
  expect(state.modelReady).toBe(false)
  await channel.retryModelPreference()
  expect(state.modelReady).toBe(false)
  expect(root.chooseModel).toHaveBeenCalledTimes(2)
})
it.each(['confirmation', 'deferred', 'failed'])('keeps restored %s choices blocked without persisting or auto-confirming', async mode => {
  const choice = { model: 'second', provider: 'configured' }
  const { state, channel, api, clients } = fixture(client => {
    vi.mocked(client.chooseModel).mockImplementation(async value => {
      client.onModelRequested(value)
      if (mode === 'confirmation') client.state.modelConfirmation = { ...value, message: 'Confirm expense' }
      if (mode === 'deferred') client.state.settingsNotice = 'Queued'
      if (mode === 'failed') client.state.settingsError = 'Network ambiguity'
    })
  })
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: choice }))
  await channel.enable()
  expect(state.modelReady).toBe(false)
  expect(state.modelRestoring).toBe(false)
  expect(state.modelError).toMatch(/confirm|not applied/i)
  expect(clients[0]!.chooseModel).toHaveBeenCalledExactlyOnceWith(choice)
  expect(vi.mocked(api.request).mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true)
})
it.each(['scope', 'choice'])('fences a delayed restoration inventory after a newer %s', async mode => {
  const inventory = deferred<void>()
  const { state, channel, api, clients } = fixture(client => {
    vi.mocked(client.refreshSettings).mockImplementation(async () => { await inventory.promise; client.state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['first', 'second'] }] })
  })
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: { model: 'second', provider: 'configured' } }))
  const enabling = channel.enable()
  await vi.waitFor(() => expect(clients[0]?.refreshSettings).toHaveBeenCalled())
  expect(state.modelReady).toBe(false)
  if (mode === 'scope') channel.scope('https://hermes.test', 'bob', 'work')
  else {
    await clients[0]!.chooseModel({ model: 'first', provider: 'configured' })
    expect(state.modelRestoring).toBe(false)
  }
  inventory.resolve()
  await enabling
  expect(clients[0]!.chooseModel).toHaveBeenCalledTimes(mode === 'scope' ? 0 : 1)
  if (mode === 'scope') expect(state.root).toBeUndefined()
  else expect(state.modelPreference).toEqual({ model: 'first', provider: 'configured' })
})
it('serializes saved choices, ignores stale acknowledgements and drops disposed queued writes', async () => {
  const { state, channel, api } = fixture()
  const pending = deferred<unknown>()
  let posts = 0
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    if (!options?.method) return snapshot([], { modelPreference: null })
    posts++
    return pending.promise
  })
  await channel.enable()
  const root = state.root!
  await root.chooseModel({ model: 'first', provider: 'configured' })
  await root.chooseModel({ model: 'second', provider: 'configured' })
  expect(posts).toBe(1)
  expect(state.modelPreference?.model).toBe('second')
  channel.dispose()
  pending.resolve({ scope, principal: 'alice', profile: 'work', modelPreference: { model: 'first', provider: 'configured' } })
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  expect(posts).toBe(1)
  expect(state.modelPreference).toBeUndefined()
  expect(state.modelReady).toBe(false)
})
it.each([false, true])('cancels a guarded switch without losing prior verified readiness (restoring saved choice: %s)', async restoring => {
  const choice = { model: 'second', provider: 'configured' }
  const { state, channel, api } = fixture(client => {
    client.state.model = 'first'; client.state.provider = 'configured'
    vi.mocked(client.chooseModel).mockImplementation(async value => {
      client.onModelRequested(value)
      client.state.modelConfirmation = { ...value, message: 'Confirm expense' }
    })
  })
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: restoring ? choice : null }))
  await channel.enable()
  const root = state.root!
  if (!restoring) await root.chooseModel(choice)
  expect(state.modelReady).toBe(false)
  root.state.modelConfirmation = undefined
  root.onModelCancelled?.()
  expect(state.modelReady).toBe(!restoring)
  expect(root.state.model).toBe('first')
  expect(vi.mocked(api.request).mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
})
it('keeps already-dispatched model saves ordered after leaving and returning to the same scope', async () => {
  const { state, channel, api } = fixture()
  const releaseFirst = deferred<void>()
  const posted: string[] = []
  let durable: { model: string; provider: string } | null = null
  vi.mocked(api.request).mockImplementation(async (_path, options) => {
    if (!options?.method) return snapshot([], { modelPreference: durable })
    const body = JSON.parse(String(options.body))
    posted.push(body.model)
    if (body.model === 'first') await releaseFirst.promise
    durable = { model: body.model, provider: body.provider }
    return { scope, principal: 'alice', profile: 'work', modelPreference: durable }
  })
  await channel.enable()
  await state.root!.chooseModel({ model: 'first', provider: 'configured' })
  await vi.waitFor(() => expect(posted).toEqual(['first']))
  channel.scope('https://hermes.test', 'alice', 'other')
  channel.scope('https://hermes.test', 'alice', 'work')
  await channel.enable()
  await state.root!.chooseModel({ model: 'second', provider: 'configured' })
  await Promise.resolve(); await Promise.resolve()
  try { expect(posted).toEqual(['first']) } finally { releaseFirst.resolve() }
  await vi.waitFor(() => expect(posted).toEqual(['first', 'second']))
  await vi.waitFor(() => expect(durable).toEqual({ model: 'second', provider: 'configured' }))
  expect(state.modelPreference).toEqual(durable)
})
it('does not restore from stale inventory after a failed settings refresh', async () => {
  const { state, channel, api, clients } = fixture(client => {
    client.state.modelProviders = [{ slug: 'configured', name: 'Configured', models: ['second'] }]
    vi.mocked(client.refreshSettings).mockImplementation(async () => { client.state.settingsError = 'Inventory unavailable' })
  })
  vi.mocked(api.request).mockResolvedValue(snapshot([], { modelPreference: { model: 'second', provider: 'configured' } }))
  await channel.enable()
  expect(state.modelReady).toBe(false)
  expect(clients[0]!.chooseModel).not.toHaveBeenCalled()
  expect(state.modelError).toMatch(/unavailable/i)
})
it('keeps older bridges usable without sending unsupported preference mutations', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  expect(state.modelReady).toBe(true)
  await state.root!.chooseModel({ model: 'second', provider: 'configured' })
  await Promise.resolve()
  expect(state.modelReady).toBe(true)
  expect(state.modelError).toMatch(/not saved/i)
  expect(vi.mocked(api.request).mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true)
})
it('marks a fresh background answer unread and pins its first durable reply key', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const messages = [{ id: 1, role: 'user', content: 'New ask' }, { id: 2, role: 'assistant', content: 'Answer' }]
  vi.mocked(api.request).mockImplementation(async () => ({ session_id: 'stored-1', profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } }))
  clients[0]!.onReply({ id: 'stored-1', profile: 'work' })
  expect(state.entries[0]!.unread).toBe(true)
  await vi.waitFor(() => expect(state.entries[0]!.unreadKey).toBe('row-2'))
  messages.push({ id: 3, role: 'assistant', content: 'Another answer' })
  await channel.preview('stored-1', true)
  expect(state.entries[0]!.unreadKey).toBe('row-2')
})

it('acknowledges only a ready owning selected thread and leaves offscreen replies unread', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const owner = clients[0]!
  const entry = state.entries[0]!
  const messages = [{ id: 1, role: 'user', content: 'New ask' }, { id: 2, role: 'assistant', content: 'Answer' }]
  vi.mocked(api.request).mockImplementation(async () => ({ session_id: entry.id, profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } }))
  await channel.preview(entry.id, true)
  channel.setReading(entry.id)
  expect(entry.unread).toBe(true)
  state.selected = entry.id
  owner.state.connection = 'recovering'
  channel.setReading(entry.id)
  expect(entry.unread).toBe(true)
  owner.state.connection = 'ready'
  owner.state.selected = 'another'
  channel.setReading(entry.id)
  expect(entry.unread).toBe(true)
  owner.state.selected = entry.id
  channel.setReading(entry.id)
  expect(entry.unread).toBeFalsy()
  expect(entry.unreadKey).toBeUndefined()
  messages.push({ id: 3, role: 'user', content: 'Followup' }, { id: 4, role: 'assistant', content: 'While following' })
  owner.onReply({ id: entry.id, profile: 'work' })
  await vi.waitFor(() => expect(entry.replyCount).toBe(3))
  expect(entry.unread).toBeFalsy()
  channel.setReading('')
  messages.push({ id: 5, role: 'assistant', content: 'Offscreen with same selection' })
  owner.onReply({ id: entry.id, profile: 'work' })
  await vi.waitFor(() => expect(entry.unreadKey).toBe('row-5'))
  expect(entry.unread).toBe(true)
  channel.setReading('')
  expect(entry.unread).toBe(true)
})

it('does not resurrect acknowledged replies from a preview already in flight', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const owner = clients[0]!, entry = state.entries[0]!
  state.selected = entry.id
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockReturnValueOnce(pending.promise)
  const preview = channel.preview(entry.id, true)
  entry.unread = true
  channel.setReading(entry.id)
  channel.setReading('')
  pending.resolve({ session_id: entry.id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'Already seen' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  await preview
  expect(owner.state.selected).toBe(entry.id)
  expect(entry.unread).toBeFalsy()
  expect(entry.unreadKey).toBeUndefined()
})

it('baselines existing history without replay, then detects unseen durable assistant rows independently of counts', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  const entry = state.entries[0]!
  let messages = [{ id: 1, role: 'user', content: 'Original root' }, { id: 2, role: 'assistant', content: 'Old answer' }]
  vi.mocked(api.request).mockImplementation(async () => ({ session_id: entry.id, profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } }))
  await channel.preview(entry.id, true)
  expect(entry.unread).toBeFalsy()
  await channel.preview(entry.id, true)
  expect(entry.unreadKey).toBeUndefined()
  messages = [{ id: 3, role: 'user', content: 'Followup' }, { id: 4, role: 'assistant', content: 'New answer, same total' }]
  await channel.preview(entry.id, true)
  expect(entry.replyCount).toBe(1)
  expect(entry.unread).toBe(true)
  expect(entry.unreadKey).toBe('row-4')
})

it('does not re-mark replies read in the thread before the feed preview catches up', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  let messages = [{ id: 1, role: 'user', content: 'Original root' }]
  vi.mocked(api.request).mockImplementation(async () => ({ session_id: 'existing', profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } }))
  await channel.preview('existing', true)
  await channel.open('existing')
  const client = clients.at(-1)!
  client.state.selected = 'existing'
  client.state.messages = [{ key: 'row-2', rowId: 2, role: 'assistant', text: 'Seen in recovered thread' }]
  channel.setReading('existing')
  channel.close()
  messages = [{ id: 2, role: 'assistant', content: 'Seen in recovered thread' }]
  await channel.preview('existing', true)
  expect(state.entries[0]!.unread).toBeFalsy()
})

it('ignores user followups, tool-only, reasoning-only, notices and rows without durable keys', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  let messages: import('../src/hermes/types').HistoryPage['messages'] = [{ id: 1, role: 'user', content: 'Original root' }]
  vi.mocked(api.request).mockImplementation(async () => ({ session_id: 'existing', profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } }))
  await channel.preview('existing', true)
  messages = [
    { id: 2, role: 'user', content: 'Followup' },
    { id: 3, role: 'assistant', content: '', reasoning: 'Thinking', tool_calls: [{ name: 'tool' }] },
    { id: 4, role: 'tool', content: 'Tool result' },
    { id: 5, role: 'assistant', content: 'Notice', display_kind: 'async_delegation_complete' },
    { id: 6, role: 'system', content: 'Process notice', display_kind: 'process_complete' },
    { id: 7, role: 'assistant', content: 'Internal', display_kind: 'internal_notification' },
    { role: 'assistant', content: 'No durable key' },
  ]
  await channel.preview('existing', true)
  expect(state.entries[0]!.unread).toBeFalsy()
  expect(state.entries[0]!.unreadKey).toBeUndefined()
  messages = [{ row_id: 8, role: 'assistant', content: 'Visible answer' }]
  await channel.preview('existing', true)
  expect(state.entries[0]!.unreadKey).toBe('row-8')
})

it('preserves unread and its baseline through failed reads, refresh, trim and stale history windows', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  let messages = [{ id: 1, role: 'user', content: 'Original root' }]
  const history = async () => ({ session_id: 'existing', profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } })
  vi.mocked(api.request).mockImplementation(history)
  await channel.preview('existing', true)
  await channel.open('existing')
  clients.at(-1)!.state.selected = 'existing'
  messages = [{ id: 2, role: 'assistant', content: 'New answer' }]
  await channel.preview('existing', true)
  channel.close(); channel.trim()
  expect(state.threads.has('existing')).toBe(false)
  expect(state.entries[0]!.unreadKey).toBe('row-2')
  vi.mocked(api.request).mockRejectedValueOnce(new Error('Offline'))
  await channel.preview('existing', true)
  expect(state.entries[0]!.unreadKey).toBe('row-2')
  expect(state.entries[0]!.error).toMatch(/unavailable/i)
  vi.mocked(api.request).mockResolvedValueOnce({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'existing', order: 1, created: 1, unread: false }], hasMore: false })
  await channel.refresh()
  expect(state.entries[0]!.unreadKey).toBe('row-2')
  await channel.open('existing')
  clients.at(-1)!.state.selected = 'existing'
  channel.setReading('existing'); channel.setReading('')
  vi.mocked(api.request).mockImplementation(history)
  messages = [{ id: 1, role: 'user', content: 'Stale window' }]
  await channel.preview('existing', true)
  messages = [{ id: 2, role: 'assistant', content: 'Previously seen answer' }]
  await channel.preview('existing', true)
  expect(state.entries[0]!.unread).toBeFalsy()
  messages = [{ id: 3, role: 'assistant', content: 'New after eviction' }]
  await channel.preview('existing', true)
  expect(state.entries[0]!.unreadKey).toBe('row-3')
})

it('clears unread baselines on scope reset and fences late callbacks and previews', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const owner = clients[0]!, entry = state.entries[0]!
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockReturnValueOnce(pending.promise)
  const preview = channel.preview(entry.id, true)
  const onChange = vi.fn()
  channel.onChange = onChange
  channel.scope('https://hermes.test', 'bob', 'work')
  channel.scope('https://hermes.test', 'alice', 'work')
  state.entries = [{ id: entry.id, order: 1, created: 1, ask: 'New scope' }]
  owner.onReply({ id: entry.id, profile: 'work' })
  pending.resolve({ session_id: entry.id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'Old scope' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  await preview
  expect(onChange).not.toHaveBeenCalled()
  expect(state.entries[0]!.unread).toBeFalsy()
  vi.mocked(api.request).mockResolvedValue({ session_id: entry.id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'Existing baseline' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  await channel.preview(entry.id, true)
  expect(state.entries[0]!.unread).toBeFalsy()
})

it('refreshes again after a live completion invalidates an older in-flight preview', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const entry = state.entries[0]!, owner = clients[0]!
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockReturnValueOnce(pending.promise).mockResolvedValue({ session_id: entry.id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'New answer' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  const preview = channel.preview(entry.id, true)
  owner.onReply({ id: entry.id, profile: 'work' })
  pending.resolve({ session_id: entry.id, profile: 'work', messages: [{ id: 1, role: 'user', content: 'Old preview' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  await preview
  await vi.waitFor(() => expect(entry.unreadKey).toBe('row-2'))
  expect(entry.unread).toBe(true)
})

it('rejects wrong-scope and evicted-controller reply callbacks without preview requests', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const entry = state.entries[0]!, owner = clients[0]!
  vi.mocked(api.request).mockClear()
  owner.onReply({ id: entry.id, profile: 'other' })
  owner.state.principal = 'bob'
  owner.onReply({ id: entry.id, profile: 'work' })
  owner.state.principal = 'alice'
  expect(entry.unread).toBeFalsy()
  owner.state.running = false
  channel.trim()
  owner.onReply({ id: entry.id, profile: 'work' })
  expect(entry.unread).toBeFalsy()
  expect(api.request).not.toHaveBeenCalled()
})

it('keeps a followed live reply read when its history refresh settles after leaving the thread', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const entry = state.entries[0]!, owner = clients[0]!
  state.selected = entry.id
  channel.setReading(entry.id)
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockReturnValueOnce(pending.promise)
  owner.onReply({ id: entry.id, profile: 'work' })
  channel.setReading('')
  pending.resolve({ session_id: entry.id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'Seen live' }], pagination: { returned: 1, offset: 0, limit: 8 } })
  await vi.waitFor(() => expect(entry.error).toBe(''))
  expect(entry.unread).toBeFalsy()
  expect(entry.unreadKey).toBeUndefined()
})

it('keeps a followed completion read when bounded previews postpone its refresh until after leaving', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.root!.state.draft = 'New ask'
  await channel.launch()
  const entry = state.entries[0]!, owner = clients[0]!
  state.entries.push({ id: 'busy-1', order: 2, created: 1, ask: 'Busy one' }, { id: 'busy-2', order: 3, created: 1, ask: 'Busy two' })
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async path => {
    const id = path.split('/')[3]!
    if (id.startsWith('busy')) await pending.promise
    return { session_id: id, profile: 'work', messages: [{ id: 2, role: 'assistant', content: 'Answer' }], pagination: { returned: 1, offset: 0, limit: 8 } }
  })
  const previews = [channel.preview('busy-1', true), channel.preview('busy-2', true)]
  state.selected = entry.id
  channel.setReading(entry.id)
  owner.onReply({ id: entry.id, profile: 'work' })
  channel.setReading('')
  pending.resolve(undefined)
  await Promise.all(previews)
  await vi.waitFor(() => expect(entry.error).toBe(''))
  expect(entry.unread).toBeFalsy()
})

it('filters old Agent members outside the feed window with bounded reference-only lookups', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.entries = [{ id: 'newest', order: 50, created: 1 }]
  vi.mocked(api.request).mockResolvedValue({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'older', order: 1, created: 1 }], hasMore: false })
  await channel.syncMembership([{ id: 'older', profile: 'work' }, { id: 'ordinary', profile: 'work' }, { id: 'older', profile: 'other' }])
  expect(api.request).toHaveBeenLastCalledWith('/api/agora/agent?profile=work&id=older&id=ordinary')
  expect(channel.isMember({ id: 'older', profile: 'work' })).toBe(true)
  expect(channel.isMember({ id: 'older', profile: 'other' })).toBe(false)
  expect(channel.isMember({ id: 'ordinary', profile: 'work' })).toBe(false)
  expect(state.entries.map(entry => entry.id)).toEqual(['newest'])
  expect(clients).toHaveLength(1)
  channel.dispose()
  expect(channel.isMember({ id: 'older', profile: 'work' })).toBe(false)
})

it('chunks visible candidates into bounded batches and coalesces overlapping membership checks', async () => {
  const { channel, api } = fixture()
  await channel.enable()
  vi.mocked(api.request).mockClear()
  const sessions = Array.from({ length: 81 }, (_, index) => ({ id: `ordinary-${index}`, profile: 'work' }))
  await Promise.all([channel.syncMembership(sessions), channel.syncMembership(sessions)])
  expect(vi.mocked(api.request).mock.calls.map(([path]) => new URL(path, 'https://agora.test').searchParams.getAll('id').length)).toEqual([40, 40, 1])
})

it('does not apply a membership batch returned after the verified scope changes', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  const delayed = deferred<unknown>()
  vi.mocked(api.request).mockReturnValueOnce(delayed.promise)
  const checking = channel.syncMembership([{ id: 'older', profile: 'work' }])
  channel.scope('https://hermes.test', 'bob', 'work')
  delayed.resolve({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'older', order: 1, created: 1 }], hasMore: false })
  await checking
  state.enabled = true
  expect(channel.isMember({ id: 'older', profile: 'work' })).toBe(false)
})

it('rejects unexpected batch members without hiding ordinary chats', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  vi.mocked(api.request).mockResolvedValue({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'unexpected', order: 1, created: 1 }], hasMore: false })
  await channel.syncMembership([{ id: 'ordinary', profile: 'work' }])
  expect(channel.isMember({ id: 'ordinary', profile: 'work' })).toBe(false)
  expect(channel.isMember({ id: 'unexpected', profile: 'work' })).toBe(false)
  expect(state.membershipError).toMatch(/Agent/i)
})

it('retains root slash commands and directs them to an owning thread before creating a chat', async () => {
  const { state, channel, clients } = fixture()
  await channel.enable(); state.root!.state.draft = '/help'
  await channel.launch()
  expect(clients[0]!.newChat).not.toHaveBeenCalled()
  expect(clients[0]!.send).not.toHaveBeenCalled()
  expect(state.root!.state.draft).toBe('/help')
  expect(state.error).toMatch(/thread/i)
})
it('refreshes reply totals without caching answer excerpts or replacing the original ask', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  vi.mocked(api.request).mockResolvedValue({ session_id: 'existing', profile: 'work', messages: [{ id: 1, role: 'user', content: 'Original root' }, { id: 2, role: 'assistant', content: 'Finished on another device' }], pagination: { returned: 2, offset: 0, limit: 8 } })
  await channel.preview('existing', true)
  expect(state.entries[0]!.ask).toBe('Original root')
  expect(state.entries[0]).toHaveProperty('replyCount', 1)
  expect(state.entries[0]).not.toHaveProperty('preview')
})
it('keeps the proven oldest ask across partial-window trim, reopen and later followups', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1 }]
  vi.mocked(api.request).mockImplementation(async path => ({ session_id: 'existing', profile: 'work', messages: path.includes('order=oldest') ? [{ id: 1, role: 'user', content: 'Original first ask' }] : Array.from({ length: 8 }, (_, index) => ({ id: index + 10, role: index % 2 ? 'assistant' : 'user', content: 'Later followup' })), pagination: { returned: path.includes('order=oldest') ? 1 : 8, offset: 0, limit: path.includes('order=oldest') ? 1 : 8 } }))
  await channel.preview('existing')
  expect(state.entries[0]!.ask).toBe('Original first ask')
  expect(state.entries[0]!.replyCount).toBeUndefined()
  await channel.open('existing')
  const child = clients.at(-1)!
  child.state.hasOlder = true
  child.state.messages = [{ key: 'later', role: 'user', text: 'Later followup' }]
  channel.close(); channel.trim()
  expect(state.entries[0]!.ask).toBe('Original first ask')
  expect(state.threads.has('existing')).toBe(false)
  await channel.open('existing')
  expect(state.entries[0]!.ask).toBe('Original first ask')
})
it('caches an accepted fresh root before its controller can acquire followups', async () => {
  const { state, channel } = fixture()
  await channel.enable()
  state.root!.state.draft = 'Original accepted root'
  await channel.launch()
  expect(state.entries[0]!.ask).toBe('Original accepted root')
})
it.each(['oldest', 'latest'])('rejects a %s preview returned for a different session', async invalid => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1 }]
  vi.mocked(api.request).mockImplementation(async path => ({ session_id: path.includes(`order=${invalid}`) ? 'other' : 'existing', profile: 'work', messages: [{ id: 1, role: 'user', content: 'Wrong scope ask' }], pagination: { returned: 1, offset: 0, limit: path.includes('order=oldest') ? 1 : 8 } }))
  await channel.preview('existing')
  expect(state.entries[0]!.ask).toBeUndefined()
  expect(state.entries[0]!.replyCount).toBeUndefined()
  expect(state.entries[0]!.error).toMatch(/unavailable/i)
})
it('counts saved visible steer followups but not tool-only or reasoning-only turns', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [{ id: 'existing', order: 1, created: 1, ask: 'Original root' }]
  const messages = [
    { id: 1, role: 'user', content: 'Original root' },
    { id: 2, role: 'assistant', content: '', reasoning: 'Reasoning without an answer' },
    { id: 3, role: 'tool', content: 'A tool result' },
    { id: 4, role: 'user', content: 'Keep it brief', display_kind: 'steer' },
    { id: 5, role: 'assistant', content: 'Answer' },
  ]
  vi.mocked(api.request).mockResolvedValue({ session_id: 'existing', profile: 'work', messages, pagination: { returned: messages.length, offset: 0, limit: 8 } })
  await channel.preview('existing', true)
  expect(state.entries[0]!.replyCount).toBe(2)
})
it('coalesces overlapping enable requests into one root controller', async () => {
  const { channel, clients } = fixture()
  await Promise.all([channel.enable(), channel.enable()])
  expect(clients).toHaveLength(1)
})
it('does not reopen a thread when an older membership lookup settles after disposal', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async () => pending.promise)
  const opening = channel.open('older')
  channel.dispose()
  pending.resolve({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'older', order: 2, created: 1 }], hasMore: false })
  await opening
  expect(state.selected).toBe('')
  expect(clients).toHaveLength(1)
})
it('opens a deep-linked member outside the loaded window through an owner-scoped lookup', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  vi.mocked(api.request).mockResolvedValue({ scope, principal: 'alice', profile: 'work', entries: [{ id: 'old', order: 2, created: 1 }], hasMore: false })
  await channel.open('old')
  expect(api.request).toHaveBeenLastCalledWith('/api/agora/agent?profile=work&id=old')
  expect(clients.at(-1)!.open).toHaveBeenCalledWith('old', 'work')
  expect(state.selected).toBe('old')
})
it('refuses to submit through a child authenticated as another principal', async () => {
  const { state, channel, clients } = fixture()
  await channel.enable()
  clients[0]!.state.principal = 'bob'
  state.root!.state.draft = 'Must not cross owners'
  await channel.launch()
  expect(clients[0]!.send).not.toHaveBeenCalled()
  expect(state.error).toMatch(/scope/i)
})
it('queues visible previews with at most two reads and keeps a metadata failure distinct from an empty channel', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  state.entries = [1, 2, 3].map(order => ({ id: `chat-${order}`, order, created: 1 }))
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async path => {
    await pending.promise
    const id = path.split('/')[3]!
    return { session_id: id, profile: 'work', messages: [{ id: 1, role: 'user', content: 'Root ask' }], pagination: { returned: 1, offset: 0, limit: path.includes('order=oldest') ? 1 : 8 } }
  })
  const previews = state.entries.map(entry => channel.preview(entry.id))
  expect(api.request).toHaveBeenCalledTimes(3)
  pending.resolve({ session_id: 'any', profile: 'work', messages: [{ id: 1, role: 'user', content: 'Root ask' }], pagination: { returned: 1, offset: 0, limit: 1 } })
  await Promise.all(previews)
  expect(state.entries.every(entry => entry.ask === 'Root ask')).toBe(true)
  vi.mocked(api.request).mockRejectedValue(new Error('Metadata unavailable'))
  await channel.refresh()
  expect(state.entries).toHaveLength(3)
  expect(state.error).toBe('Metadata unavailable')
})
it('launches independent owning chats without touching another reply draft and maps only after acceptance', async () => {
  const { state, channel, clients, api } = fixture()
  await channel.enable()
  state.root!.state.draft = 'First root'
  await channel.launch()
  expect(clients[0]!.send).toHaveBeenCalledOnce()
  expect(api.request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: 'stored-1', scope }) }))
  clients[0]!.state.draft = 'reply draft'
  state.root!.state.draft = 'Second root'
  await channel.launch()
  expect(clients[0]!.state.draft).toBe('reply draft')
  expect(clients[1]!.send).toHaveBeenCalledOnce()
  expect(clients[0]!.state.runtime).not.toBe(clients[1]!.state.runtime)
  channel.close()
  expect(clients[0]!.dispose).not.toHaveBeenCalled()
})
it('never resends an ambiguous prompt or claims a missing mapping succeeded', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  clients[0]!.send = vi.fn(async () => { clients[0]!.state.submission = 'unknown'; clients[0]!.state.uncertain = true })
  state.root!.state.draft = 'Unknown root'
  await channel.launch()
  expect(api.request).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST' }))
  expect(state.recovery).toBeTruthy()
  expect(state.error).toMatch(/unknown/i)
  await channel.launch()
  expect(clients[0]!.send).toHaveBeenCalledOnce()
})
it.each(['creation', 'attachment', 'prompt'])('keeps a %s rejection unsent and never maps its empty chat during recovery', async phase => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  const root = clients[0]!
  const draft = '  Keep my unsent ask  '
  const image = { id: 'image', name: 'fixture.png', dataUrl: 'data:image/png;base64,ZmFrZQ==', mime: 'image/png' }
  root.state.draft = draft; root.state.images = [image]
  if (phase === 'creation') root.newChat = vi.fn(async () => { root.state.selected = 'empty'; root.state.error = 'Creation rejected' })
  else root.send = vi.fn(async () => { root.state.submission = 'rejected'; root.state.error = `${phase} rejected` })
  await channel.launch()
  await channel.recoverMapping()
  expect(api.request).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST' }))
  expect(state.root).toBe(root)
  expect(root.state.draft).toBe(draft)
  expect(root.state.images).toEqual([image])
  expect(state.recoveryKind).toBe('unsent')
  await channel.resumeDraft()
  expect(state.root).not.toBe(root)
  expect(state.root!.state.draft).toBe(draft)
  expect(state.root!.state.images).toEqual([image])
  expect(clients.at(-1)!.send).not.toHaveBeenCalled()
  expect(clients.at(-1)!.newChat).not.toHaveBeenCalled()
})
it.each([true, false])('recovers a PDF ask only when stored evidence matches its exact submitted reference: %s', async matching => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  const root = clients[0]!
  const prompt = '@file:`/attachments/notes.pdf`'
  root.state.images = [{ id: 'pdf', name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjc=' }]
  root.send = vi.fn(async () => {
    root.state.messages.push({ key: 'submitted-pdf', role: 'user', text: prompt })
    root.state.submission = 'unknown'; root.state.uncertain = true
  })
  await channel.launch()
  vi.mocked(api.request).mockImplementation(async path => path.includes('/messages?')
    ? { session_id: 'stored-1', profile: 'work', messages: [{ role: 'user', content: matching ? prompt : '@file:`/attachments/other.pdf`' }], pagination: { returned: 1, offset: 0, limit: 1 } }
    : { scope, principal: 'alice', profile: 'work', entry: { id: 'stored-1', order: 1, created: 1 } })
  await channel.recoverMapping()
  expect(state.entries).toHaveLength(matching ? 1 : 0)
  if (matching) expect(state.entries[0]!.ask).toBe('notes.pdf')
  expect(root.send).toHaveBeenCalledOnce()
})

it('does not map an unknown submission without matching authoritative stored prompt evidence', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  clients[0]!.send = vi.fn(async () => { clients[0]!.state.submission = 'unknown'; clients[0]!.state.uncertain = true })
  state.root!.state.draft = 'The exact intended ask'
  await channel.launch()
  vi.mocked(api.request).mockImplementation(async path => path.includes('/messages?') ? { session_id: 'stored-1', profile: 'work', messages: [], pagination: { returned: 0, offset: 0, limit: 1 } } : { scope, principal: 'alice', profile: 'work', entry: { id: 'stored-1', order: 1, created: 1 } })
  await channel.recoverMapping()
  expect(api.request).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST' }))
  expect(state.recovery).toBe(clients[0])
  expect(state.root!.state.draft).toBe('The exact intended ask')
  expect(state.error).toMatch(/not confirmed/i)
})
it('fences mapping continuations when the authenticated scope changes', async () => {
  const { state, channel, api } = fixture()
  await channel.enable()
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async (_path, options) => options?.method === 'POST' ? pending.promise : { scope, principal: 'alice', profile: 'work', entries: [], hasMore: false })
  state.root!.state.draft = 'Old principal root'
  const launch = channel.launch()
  await vi.waitFor(() => expect(api.request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST' })))
  channel.scope('https://hermes.test', 'bob', 'work')
  pending.resolve({ scope, principal: 'alice', profile: 'work', entry: { id: 'stored-1', order: 1, created: 1 } })
  await launch
  expect(state.entries).toEqual([])
  expect(state.root).toBeUndefined()
  expect(state.busy).toBe(false)
})
