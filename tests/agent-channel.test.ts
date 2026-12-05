import { afterEach, expect, it, vi } from 'vitest'
import { AgentChannel, agentChannelState } from '../src/hermes/agent-channel'
import { ChatClient, initialState } from '../src/hermes/chat'
import { HermesApi } from '../src/hermes/api'
import { deferred } from './helpers/deferred'

const scope = JSON.stringify(['https://hermes.test', 'alice', 'work'])
const channels: AgentChannel[] = []
afterEach(() => { channels.splice(0).forEach(channel => channel.dispose()) })
function fixture() {
  const state = agentChannelState()
  const api = new HermesApi()
  const clients: ChatClient[] = []
  vi.spyOn(api, 'request').mockImplementation(async (_path, options) => options?.method === 'POST' ? { scope, principal: 'alice', profile: 'work', entry: { id: JSON.parse(String(options.body)).id, order: Number(JSON.parse(String(options.body)).id.split('-').at(-1)), created: 1 } } : { scope, principal: 'alice', profile: 'work', entries: [], hasMore: false })
  const make = () => {
    const child = initialState(); child.connection = 'ready'; child.profile = 'work'; child.launchProfile = 'work'; child.principal = 'alice'; child.endpoint = 'https://hermes.test'
    const client = { state: child, start: vi.fn(async () => {}), open: vi.fn(async () => {}), dispose: vi.fn(), newChat: vi.fn(async () => { child.selected = `stored-${clients.length}`; child.runtime = `runtime-${clients.length}` }), send: vi.fn(async () => { child.submission = 'accepted'; child.draft = ''; child.running = true }), onReply: () => {}, quarantineUncertain: vi.fn(() => { child.uncertain = true }), acknowledgeUncertain: vi.fn(() => { child.uncertain = false }) } as unknown as ChatClient
    clients.push(client); return client
  }
  const channel = new AgentChannel(state, api, make)
  channels.push(channel)
  channel.scope('https://hermes.test', 'alice', 'work')
  return { state, api, clients, channel }
}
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
  channel.hide()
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
it('does not reopen a thread when an older membership lookup settles after hiding Agent', async () => {
  const { state, channel, api, clients } = fixture()
  await channel.enable()
  const pending = deferred<unknown>()
  vi.mocked(api.request).mockImplementation(async () => pending.promise)
  const opening = channel.open('older')
  channel.hide()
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
  channel.hide()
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
